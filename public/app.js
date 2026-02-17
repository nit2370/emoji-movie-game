// ═══════════════════════════════════════════════════════
// CineEmoji — Client Application
// ═══════════════════════════════════════════════════════

const socket = io();

// ── State ───────────────────────────────────────────────
let currentView = 'landing';
let myId = null;
let isHost = false;
let roomCode = null;
let selectedAvatar = '😎';
let selectedRounds = 15;
let selectedDuration = 30;
let timerInterval = null;
let timeLeft = 30;
let hasGuessedCorrectly = false;

// ── DOM Elements ────────────────────────────────────────
const views = {
    landing: document.getElementById('landing'),
    lobby: document.getElementById('lobby'),
    game: document.getElementById('game'),
    gameOver: document.getElementById('gameOver')
};

const els = {
    playerName: document.getElementById('playerName'),
    createBtn: document.getElementById('createBtn'),
    joinToggleBtn: document.getElementById('joinToggleBtn'),
    joinSection: document.getElementById('joinSection'),
    roomCodeInput: document.getElementById('roomCodeInput'),
    joinBtn: document.getElementById('joinBtn'),
    avatarGrid: document.getElementById('avatarGrid'),
    lobbyRoomCode: document.getElementById('lobbyRoomCode'),
    copyCodeBtn: document.getElementById('copyCodeBtn'),
    shareLink: document.getElementById('shareLink'),
    copyLinkBtn: document.getElementById('copyLinkBtn'),
    hostSettings: document.getElementById('hostSettings'),
    roundsSelector: document.getElementById('roundsSelector'),
    timerSelector: document.getElementById('timerSelector'),
    playerCount: document.getElementById('playerCount'),
    playersGrid: document.getElementById('playersGrid'),
    hostControls: document.getElementById('hostControls'),
    waitingMsg: document.getElementById('waitingMsg'),
    startGameBtn: document.getElementById('startGameBtn'),
    currentRound: document.getElementById('currentRound'),
    totalRounds: document.getElementById('totalRounds'),
    timerText: document.getElementById('timerText'),
    timerFill: document.getElementById('timerFill'),
    guessedCount: document.getElementById('guessedCount'),
    totalPlayersGame: document.getElementById('totalPlayersGame'),
    emojiText: document.getElementById('emojiText'),
    hintBadge: document.getElementById('hintBadge'),
    hintText: document.getElementById('hintText'),
    guessArea: document.getElementById('guessArea'),
    guessFeedback: document.getElementById('guessFeedback'),
    guessInput: document.getElementById('guessInput'),
    guessBtn: document.getElementById('guessBtn'),
    correctDisplay: document.getElementById('correctDisplay'),
    pointsEarned: document.getElementById('pointsEarned'),
    roundEndOverlay: document.getElementById('roundEndOverlay'),
    answerEmojis: document.getElementById('answerEmojis'),
    answerText: document.getElementById('answerText'),
    answerStats: document.getElementById('answerStats'),
    nextRoundCountdown: document.getElementById('nextRoundCountdown'),
    leaderboardList: document.getElementById('leaderboardList'),
    fullLeaderboard: document.getElementById('fullLeaderboard'),
    playAgainBtn: document.getElementById('playAgainBtn'),
    gameOverControls: document.getElementById('gameOverControls'),
    toastContainer: document.getElementById('toastContainer'),
    confetti: document.getElementById('confetti')
};

// ── View Switching ──────────────────────────────────────
function switchView(name) {
    Object.values(views).forEach(v => v.classList.remove('active'));
    views[name].classList.add('active');
    currentView = name;
}

// ── Toast Notifications ─────────────────────────────────
function showToast(message, type = 'info') {
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;
    els.toastContainer.appendChild(toast);
    setTimeout(() => toast.remove(), 3000);
}

// ── Avatar Selection ────────────────────────────────────
els.avatarGrid.addEventListener('click', (e) => {
    const btn = e.target.closest('.avatar-btn');
    if (!btn) return;
    document.querySelectorAll('.avatar-btn').forEach(b => b.classList.remove('selected'));
    btn.classList.add('selected');
    selectedAvatar = btn.dataset.avatar;
});

// ── Round Selector ──────────────────────────────────────
els.roundsSelector.addEventListener('click', (e) => {
    const btn = e.target.closest('.round-opt');
    if (!btn) return;
    els.roundsSelector.querySelectorAll('.round-opt').forEach(b => b.classList.remove('selected'));
    btn.classList.add('selected');
    selectedRounds = parseInt(btn.dataset.rounds);
    socket.emit('update-settings', { totalRounds: selectedRounds });
});

els.timerSelector.addEventListener('click', (e) => {
    const btn = e.target.closest('.round-opt');
    if (!btn) return;
    els.timerSelector.querySelectorAll('.round-opt').forEach(b => b.classList.remove('selected'));
    btn.classList.add('selected');
    selectedDuration = parseInt(btn.dataset.time);
    socket.emit('update-settings', { roundDuration: selectedDuration });
});

// ── Create Room ─────────────────────────────────────────
els.createBtn.addEventListener('click', () => {
    const name = els.playerName.value.trim();
    if (!name) {
        els.playerName.focus();
        els.playerName.style.borderColor = 'var(--error)';
        setTimeout(() => els.playerName.style.borderColor = '', 1500);
        return;
    }
    socket.emit('create-room', {
        playerName: name,
        avatar: selectedAvatar,
        totalRounds: selectedRounds,
        roundDuration: selectedDuration
    });
});

// ── Join Room Toggle/Submit ─────────────────────────────
els.joinToggleBtn.addEventListener('click', () => {
    els.joinSection.classList.toggle('hidden');
    if (!els.joinSection.classList.contains('hidden')) {
        els.roomCodeInput.focus();
    }
});

els.joinBtn.addEventListener('click', joinRoom);
els.roomCodeInput.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') joinRoom();
});

function joinRoom() {
    const name = els.playerName.value.trim();
    const code = els.roomCodeInput.value.trim();
    if (!name) {
        els.playerName.focus();
        els.playerName.style.borderColor = 'var(--error)';
        setTimeout(() => els.playerName.style.borderColor = '', 1500);
        return;
    }
    if (!code || code.length < 4) {
        els.roomCodeInput.focus();
        els.roomCodeInput.style.borderColor = 'var(--error)';
        setTimeout(() => els.roomCodeInput.style.borderColor = '', 1500);
        return;
    }
    socket.emit('join-room', { roomCode: code, playerName: name, avatar: selectedAvatar });
}

// ── Start Game ──────────────────────────────────────────
els.startGameBtn.addEventListener('click', () => {
    socket.emit('start-game');
});

// ── Submit Guess ────────────────────────────────────────
els.guessBtn.addEventListener('click', submitGuess);
els.guessInput.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') submitGuess();
});

function submitGuess() {
    const guess = els.guessInput.value.trim();
    if (!guess || hasGuessedCorrectly) return;
    socket.emit('submit-guess', { guess });
    els.guessInput.value = '';
}

// ── Play Again ──────────────────────────────────────────
els.playAgainBtn.addEventListener('click', () => {
    socket.emit('play-again');
});

// ── Copy Handlers ───────────────────────────────────────
els.copyCodeBtn.addEventListener('click', () => {
    navigator.clipboard.writeText(roomCode).then(() => showToast('Room code copied!', 'success'));
});
els.copyLinkBtn.addEventListener('click', () => {
    navigator.clipboard.writeText(els.shareLink.value).then(() => showToast('Link copied!', 'success'));
});

// ═══ SOCKET EVENTS ══════════════════════════════════════

socket.on('connect', () => {
    myId = socket.id;
    // Check URL for room code
    const params = new URLSearchParams(window.location.search);
    const urlRoom = params.get('room');
    if (urlRoom) {
        els.roomCodeInput.value = urlRoom.toUpperCase();
        els.joinSection.classList.remove('hidden');
    }
});

socket.on('room-created', ({ roomCode: code }) => {
    roomCode = code;
    isHost = true;
    updateLobbyUI();
    switchView('lobby');
    showToast('Room created! Share the code with friends.', 'success');
});

socket.on('room-joined', ({ roomCode: code }) => {
    roomCode = code;
    updateLobbyUI();
    switchView('lobby');
    showToast('Joined the room!', 'success');
});

socket.on('room-update', (state) => {
    isHost = state.hostId === myId;
    updatePlayersGrid(state.players);
    updateLeaderboard(state.players);
    els.playerCount.textContent = state.players.length;
    els.totalPlayersGame.textContent = state.players.length;

    // Update host controls visibility
    if (currentView === 'lobby') {
        els.hostControls.classList.toggle('hidden', !isHost);
        els.waitingMsg.classList.toggle('hidden', isHost);
        els.hostSettings.classList.toggle('hidden', !isHost);
    }
});

socket.on('player-joined', ({ playerName, playerCount }) => {
    showToast(`${playerName} joined! (${playerCount} players)`, 'info');
});

socket.on('player-left', ({ playerName, playerCount }) => {
    showToast(`${playerName} left (${playerCount} players)`, 'info');
});

socket.on('host-changed', ({ newHostName, newHostId }) => {
    isHost = newHostId === myId;
    showToast(`${newHostName} is now the host`, 'info');
});

socket.on('error-msg', ({ message }) => {
    showToast(message, 'error');
});

// ── Game Events ─────────────────────────────────────────
socket.on('game-started', ({ totalRounds }) => {
    els.totalRounds.textContent = totalRounds;
    switchView('game');
});

socket.on('new-round', ({ roundNumber, totalRounds, emojis, duration }) => {
    hasGuessedCorrectly = false;
    els.currentRound.textContent = roundNumber;
    els.totalRounds.textContent = totalRounds;
    els.emojiText.textContent = emojis;
    els.guessedCount.textContent = '0';
    els.guessFeedback.textContent = '';
    els.guessFeedback.className = 'guess-feedback';
    els.guessArea.classList.remove('hidden');
    els.correctDisplay.classList.add('hidden');
    els.roundEndOverlay.classList.add('hidden');
    els.hintBadge.classList.add('hidden');
    els.guessInput.value = '';
    els.guessInput.focus();

    // Reset and start timer
    startTimer(duration);

    // Re-trigger emoji animation
    els.emojiText.style.animation = 'none';
    requestAnimationFrame(() => {
        els.emojiText.style.animation = 'emojiPop 0.5s ease';
    });
});

socket.on('hint-revealed', ({ genre, year, firstLetter, letterCount }) => {
    els.hintBadge.classList.remove('hidden');
    els.hintText.textContent = `${genre} • ${year} • Starts with "${firstLetter}" • ${letterCount} characters`;
});

socket.on('guess-result', ({ correct, points, matchType, multiplier, answer }) => {
    if (correct) {
        hasGuessedCorrectly = true;
        els.guessArea.classList.add('hidden');
        els.correctDisplay.classList.remove('hidden');
        els.pointsEarned.textContent = points;

        // Show different feedback based on match type
        const matchLabels = {
            exact: { icon: '🎯', text: 'Exact match!', toast: `🎯 Exact! +${points} points` },
            close: { icon: '✅', text: 'Close enough!', toast: `✅ Close enough! +${points} points` },
            partial: { icon: '🟡', text: `Partial match (${Math.round(multiplier * 100)}%)`, toast: `🟡 Partial match! +${points} points (${Math.round(multiplier * 100)}%)` }
        };
        const label = matchLabels[matchType] || matchLabels.exact;

        // Update the correct display with match info
        const checkEl = els.correctDisplay.querySelector('.correct-check');
        const textEl = els.correctDisplay.querySelector('.correct-text');
        checkEl.textContent = label.icon;
        textEl.innerHTML = `${label.text} +<span id="pointsEarned">${points}</span> pts`;
        if (matchType === 'partial') {
            textEl.style.color = 'var(--accent3)';
        } else {
            textEl.style.color = 'var(--success)';
        }
        showToast(label.toast, 'success');
    } else {
        els.guessFeedback.textContent = '❌ Wrong guess, try again!';
        els.guessFeedback.className = 'guess-feedback wrong';
        setTimeout(() => {
            els.guessFeedback.textContent = '';
            els.guessFeedback.className = 'guess-feedback';
        }, 1500);
    }
});

socket.on('player-guessed', ({ playerName, totalCorrect, totalPlayers }) => {
    els.guessedCount.textContent = totalCorrect;
});

socket.on('round-ended', ({ answer, emojis, correctCount, totalPlayers }) => {
    clearInterval(timerInterval);
    els.roundEndOverlay.classList.remove('hidden');
    els.answerEmojis.textContent = emojis;
    els.answerText.textContent = answer;
    els.answerStats.textContent = `${correctCount} out of ${totalPlayers} players guessed correctly`;

    // Countdown to next round
    let cd = 4;
    els.nextRoundCountdown.textContent = cd;
    const cdInterval = setInterval(() => {
        cd--;
        els.nextRoundCountdown.textContent = cd;
        if (cd <= 0) clearInterval(cdInterval);
    }, 1000);
});

socket.on('game-over', ({ leaderboard }) => {
    switchView('gameOver');
    renderGameOver(leaderboard);
    launchConfetti();

    // Only host sees Play Again
    els.gameOverControls.classList.toggle('hidden', !isHost);
});

socket.on('back-to-lobby', () => {
    switchView('lobby');
    showToast('Back to lobby! Get ready for another round.', 'info');
});

// ═══ UI HELPERS ═════════════════════════════════════════

function updateLobbyUI() {
    els.lobbyRoomCode.textContent = roomCode;
    const shareUrl = `${window.location.origin}${window.location.pathname}?room=${roomCode}`;
    els.shareLink.value = shareUrl;
    // Update URL without reload
    window.history.replaceState(null, '', `?room=${roomCode}`);
}

function updatePlayersGrid(players) {
    els.playersGrid.innerHTML = players.map(p => `
    <div class="player-card ${p.isHost ? 'host' : ''}">
      <div class="player-avatar">${p.avatar}</div>
      <div class="player-name">${escapeHtml(p.name)}</div>
      ${p.isHost ? '<div class="host-badge">👑 Host</div>' : ''}
    </div>
  `).join('');
}

function updateLeaderboard(players) {
    els.leaderboardList.innerHTML = players.map((p, i) => `
    <div class="lb-row ${p.hasGuessedCorrectly ? 'guessed' : ''}">
      <span class="lb-rank">${i + 1}</span>
      <span class="lb-avatar">${p.avatar}</span>
      <span class="lb-name">${escapeHtml(p.name)}</span>
      <span class="lb-score">${p.score}</span>
    </div>
  `).join('');
}

function startTimer(duration) {
    clearInterval(timerInterval);
    timeLeft = duration;
    els.timerText.textContent = timeLeft;
    els.timerFill.style.strokeDashoffset = '0';
    els.timerFill.classList.remove('warning', 'danger');

    timerInterval = setInterval(() => {
        timeLeft--;
        els.timerText.textContent = Math.max(0, timeLeft);

        const pct = ((duration - timeLeft) / duration) * 100;
        els.timerFill.style.strokeDashoffset = pct;

        if (timeLeft <= duration * 0.25) {
            els.timerFill.classList.add('danger');
            els.timerFill.classList.remove('warning');
        } else if (timeLeft <= duration * 0.5) {
            els.timerFill.classList.add('warning');
        }

        if (timeLeft <= 0) clearInterval(timerInterval);
    }, 1000);
}

function renderGameOver(leaderboard) {
    // Podium
    const slots = ['podium1', 'podium2', 'podium3'];
    const indices = [0, 1, 2];
    indices.forEach((idx, i) => {
        const el = document.getElementById(slots[i]);
        if (leaderboard[idx]) {
            el.style.display = 'block';
            el.querySelector('.podium-avatar').textContent = leaderboard[idx].avatar;
            el.querySelector('.podium-name').textContent = leaderboard[idx].name;
            el.querySelector('.podium-score').textContent = `${leaderboard[idx].score} pts`;
        } else {
            el.style.display = 'none';
        }
    });

    // Full leaderboard
    els.fullLeaderboard.innerHTML = '<h3 style="margin-bottom:0.75rem;">📊 Full Rankings</h3>' +
        leaderboard.map((p, i) => `
      <div class="fl-row">
        <span class="fl-rank">#${i + 1}</span>
        <span class="fl-avatar">${p.avatar}</span>
        <span class="fl-name">${escapeHtml(p.name)}</span>
        <span class="fl-score">${p.score} pts</span>
      </div>
    `).join('');
}

function launchConfetti() {
    els.confetti.innerHTML = '';
    const colors = ['#8b5cf6', '#06b6d4', '#f59e0b', '#10b981', '#ef4444', '#ec4899', '#f97316'];
    for (let i = 0; i < 80; i++) {
        const piece = document.createElement('div');
        piece.className = 'confetti-piece';
        piece.style.left = Math.random() * 100 + '%';
        piece.style.backgroundColor = colors[Math.floor(Math.random() * colors.length)];
        piece.style.animationDuration = (2 + Math.random() * 3) + 's';
        piece.style.animationDelay = (Math.random() * 2) + 's';
        piece.style.width = (6 + Math.random() * 8) + 'px';
        piece.style.height = (6 + Math.random() * 8) + 'px';
        piece.style.borderRadius = Math.random() > 0.5 ? '50%' : '2px';
        els.confetti.appendChild(piece);
    }
    setTimeout(() => els.confetti.innerHTML = '', 6000);
}

function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
}
