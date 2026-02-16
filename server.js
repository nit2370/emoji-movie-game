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

    // ── SUBMIT GUESS ──────────────────────────────────────
    socket.on('submit-guess', ({ guess }) => {
        const room = rooms.get(socket.roomCode);
        if (!room || room.status !== 'playing' || !room.currentRound) return;

        const round = room.currentRound;
        if (round.correctPlayers.includes(socket.id)) return; // Already guessed
        if (round.ended) return;

        const player = room.players.get(socket.id);
        if (!player) return;

        const normalizedGuess = guess.toLowerCase().trim().replace(/[^a-z0-9\s]/g, '');
        const normalizedAnswer = round.movie.title.toLowerCase().trim().replace(/[^a-z0-9\s]/g, '');

        // Check for correct answer (flexible matching)
        const isCorrect = normalizedGuess === normalizedAnswer ||
            normalizedAnswer.includes(normalizedGuess) && normalizedGuess.length >= Math.min(4, normalizedAnswer.length) ||
            normalizedGuess.includes(normalizedAnswer);

        if (isCorrect) {
            const elapsed = Date.now() - round.startTime;
            const points = calculatePoints(elapsed, room.settings.roundDuration * 1000);
            player.score += points;
            round.correctPlayers.push(socket.id);

            socket.emit('guess-result', { correct: true, points, answer: round.movie.title });
            io.to(room.code).emit('player-guessed', {
                playerName: player.name,
                playerId: socket.id,
                points,
                totalCorrect: round.correctPlayers.length,
                totalPlayers: room.players.size
            });
            io.to(room.code).emit('room-update', getRoomState(room));

            // If everyone guessed, end round early
            if (round.correctPlayers.length === room.players.size) {
                endRound(room);
            }
        } else {
            socket.emit('guess-result', { correct: false });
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
