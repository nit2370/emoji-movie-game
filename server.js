const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { v4: uuidv4 } = require('uuid');
const movies = require('./movies');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: '*' },
    pingTimeout: 60000,
    pingInterval: 25000
});

app.use(express.static('public'));

// ── In-Memory State ─────────────────────────────────────────
const rooms = new Map();

function generateRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
    return rooms.has(code) ? generateRoomCode() : code;
}

function shuffleArray(arr) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

function calculatePoints(elapsedMs, roundDuration) {
    const seconds = elapsedMs / 1000;
    const quarter = roundDuration / 4;
    if (seconds <= quarter) return 100;
    if (seconds <= quarter * 2) return 80;
    if (seconds <= quarter * 3) return 60;
    return 40;
}

// ── Fuzzy Matching Engine ───────────────────────────────────
function levenshteinDistance(a, b) {
    if (a.length === 0) return b.length;
    if (b.length === 0) return a.length;
    const matrix = [];
    for (let i = 0; i <= b.length; i++) matrix[i] = [i];
    for (let j = 0; j <= a.length; j++) matrix[0][j] = j;
    for (let i = 1; i <= b.length; i++) {
        for (let j = 1; j <= a.length; j++) {
            const cost = a[j - 1] === b[i - 1] ? 0 : 1;
            matrix[i][j] = Math.min(
                matrix[i - 1][j] + 1,       // deletion
                matrix[i][j - 1] + 1,       // insertion
                matrix[i - 1][j - 1] + cost // substitution
            );
        }
    }
    return matrix[b.length][a.length];
}

function normalize(str) {
    return str.toLowerCase().trim().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ');
}

// Common filler words to ignore when matching
const FILLER_WORDS = new Set(['the', 'a', 'an', 'of', 'and', 'in', 'on', 'at', 'to', 'for', 'is', 'it']);

function getContentWords(str) {
    return normalize(str).split(' ').filter(w => w.length > 0);
}

function getCoreWords(str) {
    return getContentWords(str).filter(w => !FILLER_WORDS.has(w));
}

function stringSimilarity(a, b) {
    const maxLen = Math.max(a.length, b.length);
    if (maxLen === 0) return 1;
    return 1 - (levenshteinDistance(a, b) / maxLen);
}

// Returns: { matchType: 'exact'|'close'|'partial'|'none', multiplier: 0-1 }
function evaluateGuess(guess, answer) {
    const normGuess = normalize(guess);
    const normAnswer = normalize(answer);

    // 1. Exact match
    if (normGuess === normAnswer) {
        return { matchType: 'exact', multiplier: 1.0 };
    }

    // 2. Full string similarity (catches typos like "teh lion knig" → "the lion king")
    const fullSimilarity = stringSimilarity(normGuess, normAnswer);
    if (fullSimilarity >= 0.80) {
        return { matchType: 'close', multiplier: 1.0 };
    }

    // 3. Guess contains the full answer or answer contains guess (with min length)
    if (normGuess.includes(normAnswer) || 
        (normAnswer.includes(normGuess) && normGuess.length >= Math.min(4, normAnswer.length))) {
        return { matchType: 'close', multiplier: 1.0 };
    }

    // 4. Word-level matching — core words (ignoring "the", "a", "of" etc.)
    const guessWords = getCoreWords(guess);
    const answerWords = getCoreWords(answer);

    if (answerWords.length > 0) {
        let matchedWords = 0;
        const usedGuessWords = new Set();

        for (const aw of answerWords) {
            let bestMatch = 0;
            let bestIdx = -1;
            for (let i = 0; i < guessWords.length; i++) {
                if (usedGuessWords.has(i)) continue;
                const sim = stringSimilarity(guessWords[i], aw);
                if (sim > bestMatch) {
                    bestMatch = sim;
                    bestIdx = i;
                }
            }
            // Word matches if similarity ≥ 0.70 (tolerates typos per word)
            if (bestMatch >= 0.70 && bestIdx !== -1) {
                matchedWords++;
                usedGuessWords.add(bestIdx);
            }
        }

        const wordMatchRatio = matchedWords / answerWords.length;

        // All core words matched (with typo tolerance per word) = full credit
        if (wordMatchRatio >= 0.95) {
            return { matchType: 'close', multiplier: 1.0 };
        }
        // Most core words matched = 75% credit
        if (wordMatchRatio >= 0.60) {
            return { matchType: 'partial', multiplier: 0.75 };
        }
        // Some core words matched = 50% credit
        if (matchedWords >= 1 && wordMatchRatio >= 0.40) {
            return { matchType: 'partial', multiplier: 0.50 };
        }
    }

    // 5. Last resort: check if any long substring matches (for single-word movie names with typos)
    if (normGuess.length >= 4 && normAnswer.length >= 4) {
        const similarity = stringSimilarity(normGuess, normAnswer);
        if (similarity >= 0.65) {
            return { matchType: 'partial', multiplier: 0.50 };
        }
    }

    return { matchType: 'none', multiplier: 0 };
}

function getRoomState(room) {
    const players = Array.from(room.players.values()).map(p => ({
        id: p.id,
        name: p.name,
        score: p.score,
        avatar: p.avatar,
        isHost: p.id === room.hostId,
        hasGuessedCorrectly: room.currentRound ? (room.currentRound.correctPlayers || []).includes(p.id) : false
    }));
    players.sort((a, b) => b.score - a.score);
    return {
        roomCode: room.code,
        players,
        hostId: room.hostId,
        status: room.status,
        totalRounds: room.totalRounds,
        currentRoundNumber: room.currentRoundNumber,
        settings: room.settings
    };
}

// ── Socket.io Events ────────────────────────────────────────
io.on('connection', (socket) => {
    console.log(`Connected: ${socket.id}`);

    // ── CREATE ROOM ───────────────────────────────────────
    socket.on('create-room', ({ playerName, avatar, totalRounds, roundDuration }) => {
        const code = generateRoomCode();
        const room = {
            code,
            hostId: socket.id,
            players: new Map(),
            status: 'lobby', // lobby, playing, finished
            totalRounds: totalRounds || 10,
            currentRoundNumber: 0,
            currentRound: null,
            moviePool: shuffleArray(movies),
            movieIndex: 0,
            settings: {
                roundDuration: roundDuration || 30
            }
        };
        room.players.set(socket.id, {
            id: socket.id,
            name: playerName,
            score: 0,
            avatar: avatar || '😎'
        });
        rooms.set(code, room);
        socket.join(code);
        socket.roomCode = code;

        socket.emit('room-created', { roomCode: code });
        io.to(code).emit('room-update', getRoomState(room));
        console.log(`Room ${code} created by ${playerName}`);
    });

    // ── JOIN ROOM ─────────────────────────────────────────
    socket.on('join-room', ({ roomCode, playerName, avatar }) => {
        const code = roomCode.toUpperCase().trim();
        const room = rooms.get(code);
        if (!room) {
            socket.emit('error-msg', { message: 'Room not found! Check the code and try again.' });
            return;
        }
        if (room.players.size >= 50) {
            socket.emit('error-msg', { message: 'Room is full! (max 50 players)' });
            return;
        }
        if (room.status !== 'lobby') {
            socket.emit('error-msg', { message: 'Game already in progress! Wait for the next game.' });
            return;
        }

        room.players.set(socket.id, {
            id: socket.id,
            name: playerName,
            score: 0,
            avatar: avatar || '🎮'
        });
        socket.join(code);
        socket.roomCode = code;

        socket.emit('room-joined', { roomCode: code });
        io.to(code).emit('room-update', getRoomState(room));
        io.to(code).emit('player-joined', { playerName, playerCount: room.players.size });
        console.log(`${playerName} joined room ${code} (${room.players.size} players)`);
    });

    // ── START GAME ────────────────────────────────────────
    socket.on('start-game', () => {
        const room = rooms.get(socket.roomCode);
        if (!room || room.hostId !== socket.id) return;
        if (room.players.size < 1) { // Allow solo for testing, change to 2 for prod
            socket.emit('error-msg', { message: 'Need at least 2 players to start!' });
            return;
        }

        room.status = 'playing';
        room.currentRoundNumber = 0;
        room.moviePool = shuffleArray(movies);
        room.movieIndex = 0;

        // Reset scores
        for (const p of room.players.values()) p.score = 0;

        io.to(room.code).emit('game-started', { totalRounds: room.totalRounds });
        startNextRound(room);
    });

    // ── SUBMIT GUESS (Fuzzy + Partial) ───────────────────
    socket.on('submit-guess', ({ guess }) => {
        const room = rooms.get(socket.roomCode);
        if (!room || room.status !== 'playing' || !room.currentRound) return;

        const round = room.currentRound;
        if (round.correctPlayers.includes(socket.id)) return; // Already got full/partial credit
        if (round.ended) return;

        const player = room.players.get(socket.id);
        if (!player) return;

        const result = evaluateGuess(guess, round.movie.title);

        if (result.matchType === 'none') {
            socket.emit('guess-result', { correct: false, matchType: 'none' });
            return;
        }

        const elapsed = Date.now() - round.startTime;
        const basePoints = calculatePoints(elapsed, room.settings.roundDuration * 1000);
        const points = Math.round(basePoints * result.multiplier);

        player.score += points;
        round.correctPlayers.push(socket.id);

        socket.emit('guess-result', {
            correct: true,
            points,
            matchType: result.matchType,
            multiplier: result.multiplier,
            answer: result.matchType === 'exact' || result.matchType === 'close' ? round.movie.title : null
        });
        io.to(room.code).emit('player-guessed', {
            playerName: player.name,
            playerId: socket.id,
            points,
            matchType: result.matchType,
            totalCorrect: round.correctPlayers.length,
            totalPlayers: room.players.size
        });
        io.to(room.code).emit('room-update', getRoomState(room));

        // If everyone guessed, end round early
        if (round.correctPlayers.length === room.players.size) {
            endRound(room);
        }
    });

    // ── SKIP ROUND (Host only) ───────────────────────────
    socket.on('skip-round', () => {
        const room = rooms.get(socket.roomCode);
        if (!room || room.hostId !== socket.id || !room.currentRound) return;
        endRound(room);
    });

    // ── PLAY AGAIN ────────────────────────────────────────
    socket.on('play-again', () => {
        const room = rooms.get(socket.roomCode);
        if (!room || room.hostId !== socket.id) return;

        room.status = 'lobby';
        room.currentRoundNumber = 0;
        room.currentRound = null;
        for (const p of room.players.values()) p.score = 0;

        io.to(room.code).emit('back-to-lobby');
        io.to(room.code).emit('room-update', getRoomState(room));
    });

    // ── UPDATE SETTINGS (Host only) ───────────────────────
    socket.on('update-settings', ({ totalRounds, roundDuration }) => {
        const room = rooms.get(socket.roomCode);
        if (!room || room.hostId !== socket.id) return;
        if (totalRounds) room.totalRounds = totalRounds;
        if (roundDuration) room.settings.roundDuration = roundDuration;
        io.to(room.code).emit('room-update', getRoomState(room));
    });

    // ── DISCONNECT ────────────────────────────────────────
    socket.on('disconnect', () => {
        const code = socket.roomCode;
        if (!code) return;
        const room = rooms.get(code);
        if (!room) return;

        const player = room.players.get(socket.id);
        room.players.delete(socket.id);

        if (room.players.size === 0) {
            // Cleanup empty room
            if (room.currentRound && room.currentRound.timer) clearTimeout(room.currentRound.timer);
            if (room.currentRound && room.currentRound.hintTimer) clearTimeout(room.currentRound.hintTimer);
            rooms.delete(code);
            console.log(`Room ${code} deleted (empty)`);
            return;
        }

        // Transfer host if needed
        if (room.hostId === socket.id) {
            const newHost = room.players.values().next().value;
            room.hostId = newHost.id;
            io.to(code).emit('host-changed', { newHostName: newHost.name, newHostId: newHost.id });
        }

        io.to(code).emit('player-left', { playerName: player ? player.name : 'Unknown', playerCount: room.players.size });
        io.to(code).emit('room-update', getRoomState(room));
        console.log(`${player ? player.name : socket.id} left room ${code}`);
    });
});

// ── Round Management ────────────────────────────────────────
function startNextRound(room) {
    room.currentRoundNumber++;
    if (room.currentRoundNumber > room.totalRounds || room.movieIndex >= room.moviePool.length) {
        endGame(room);
        return;
    }

    const movie = room.moviePool[room.movieIndex++];
    room.currentRound = {
        movie,
        startTime: Date.now(),
        correctPlayers: [],
        hintRevealed: false,
        ended: false,
        timer: null,
        hintTimer: null
    };

    io.to(room.code).emit('new-round', {
        roundNumber: room.currentRoundNumber,
        totalRounds: room.totalRounds,
        emojis: movie.emojis,
        duration: room.settings.roundDuration
    });

    // Hint after half the time
    room.currentRound.hintTimer = setTimeout(() => {
        if (room.currentRound && !room.currentRound.ended) {
            room.currentRound.hintRevealed = true;
            io.to(room.code).emit('hint-revealed', {
                genre: movie.genre,
                year: movie.year,
                letterCount: movie.title.length,
                firstLetter: movie.title[0]
            });
        }
    }, (room.settings.roundDuration / 2) * 1000);

    // End round after time's up
    room.currentRound.timer = setTimeout(() => {
        endRound(room);
    }, room.settings.roundDuration * 1000);
}

function endRound(room) {
    if (!room.currentRound || room.currentRound.ended) return;
    room.currentRound.ended = true;

    if (room.currentRound.timer) clearTimeout(room.currentRound.timer);
    if (room.currentRound.hintTimer) clearTimeout(room.currentRound.hintTimer);

    io.to(room.code).emit('round-ended', {
        answer: room.currentRound.movie.title,
        emojis: room.currentRound.movie.emojis,
        correctCount: room.currentRound.correctPlayers.length,
        totalPlayers: room.players.size
    });

    io.to(room.code).emit('room-update', getRoomState(room));

    // Auto-advance to next round after 4 seconds
    setTimeout(() => {
        if (room.status === 'playing') {
            startNextRound(room);
        }
    }, 4000);
}

function endGame(room) {
    room.status = 'finished';
    room.currentRound = null;

    const leaderboard = Array.from(room.players.values())
        .map(p => ({ name: p.name, score: p.score, avatar: p.avatar, id: p.id }))
        .sort((a, b) => b.score - a.score);

    io.to(room.code).emit('game-over', { leaderboard });
    io.to(room.code).emit('room-update', getRoomState(room));
}

// ── Start Server ────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`🎬 Emoji Movie Game running on http://localhost:${PORT}`);
});
