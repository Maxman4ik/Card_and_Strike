const http = require('http');
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');

const server = http.createServer((req, res) => {
  if (req.url === '/' || req.url === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
  } else {
    res.writeHead(404);
    res.end('Not found');
  }
});

const wss = new WebSocket.Server({ server });

// Game state
const lobbies = {}; // lobbyCode -> { players: [], gameState: null, inMatch: false }
const playerLobby = {}; // ws -> lobbyCode

function generateCode() {
  return Math.random().toString(36).substr(2, 6).toUpperCase();
}

function createDeck() {
  const suits = ['♠', '♥', '♦', '♣'];
  const values = [
    { name: '2', value: 2 }, { name: '3', value: 3 }, { name: '4', value: 4 },
    { name: '5', value: 5 }, { name: '6', value: 6 }, { name: '7', value: 7 },
    { name: '8', value: 8 }, { name: '9', value: 9 }, { name: '10', value: 10 },
    { name: 'J', value: 11 }, { name: 'Q', value: 12 }, { name: 'K', value: 13 },
    { name: 'A', value: 14 }
  ];
  const deck = [];
  for (const suit of suits) {
    for (const val of values) {
      deck.push({ name: val.name, suit, value: val.value, id: `${val.name}${suit}` });
    }
  }
  deck.push({ name: 'Joker', suit: '★', value: 15, id: 'Joker1' });
  deck.push({ name: 'Joker', suit: '★', value: 15, id: 'Joker2' });
  return deck;
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function dealHands(deck, handSize = 5, targetSum = 40) {
  // Try to deal hands where each hand sums to approximately targetSum
  const shuffled = shuffle(deck);
  // Simple deal: give first handSize cards to p1, next to p2
  // But we need sums ~40. Let's try multiple times.
  for (let attempt = 0; attempt < 1000; attempt++) {
    const s = shuffle(deck);
    const h1 = s.slice(0, handSize);
    const h2 = s.slice(handSize, handSize * 2);
    const sum1 = h1.reduce((a, c) => a + c.value, 0);
    const sum2 = h2.reduce((a, c) => a + c.value, 0);
    if (Math.abs(sum1 - targetSum) <= 5 && Math.abs(sum2 - targetSum) <= 5) {
      return { hand1: h1, hand2: h2 };
    }
  }
  // Fallback: just shuffle and take
  const s = shuffle(deck);
  return { hand1: s.slice(0, handSize), hand2: s.slice(handSize, handSize * 2) };
}

function initMatch(lobby) {
  const deck = createDeck();
  const { hand1, hand2 } = dealHands(deck, 5, 40);
  lobby.gameState = {
    round: 1,
    maxRounds: 10,
    scores: [0, 0],
    hands: [hand1, hand2],
    played: [null, null],
    roundHistory: [],
    phase: 'playing', // playing | reveal | end
    overtimeRound: 0,
    overtime: false,
    roundCardsCount: 1, // cards to play per round (overtime)
    timer: null,
    timerStart: null,
    usedCardIds: new Set(),
  };
}

function getOvertimeCards(overtimeRound) {
  if (overtimeRound === 1) return 3;
  if (overtimeRound === 2) return 2;
  return 1;
}

function determineWinner(card1, card2) {
  // Special: 2 beats Joker
  if (card1.value === 2 && card2.value === 15) return 0; // p1 wins
  if (card2.value === 2 && card1.value === 15) return 1; // p2 wins
  if (card1.value > card2.value) return 0;
  if (card2.value > card1.value) return 1;
  return -1; // tie
}

function send(ws, data) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

function broadcast(lobby, data, exceptIdx = -1) {
  lobby.players.forEach((p, i) => {
    if (i !== exceptIdx) send(p.ws, data);
  });
}

function sendGameState(lobby) {
  const gs = lobby.gameState;
  lobby.players.forEach((p, i) => {
    send(p.ws, {
      type: 'game_state',
      round: gs.round,
      maxRounds: gs.maxRounds,
      scores: gs.scores,
      hand: gs.hands[i],
      opponentHandSize: gs.hands[1 - i].length,
      played: [gs.played[0] ? true : false, gs.played[1] ? true : false],
      phase: gs.phase,
      overtime: gs.overtime,
      overtimeRound: gs.overtimeRound,
      roundCardsCount: gs.roundCardsCount,
      history: gs.roundHistory,
    });
  });
}

function startRoundTimer(lobby) {
  const gs = lobby.gameState;
  if (gs.timer) clearTimeout(gs.timer);
  gs.timerStart = Date.now();
  // Broadcast timer start
  broadcast(lobby, { type: 'timer_start', duration: 20000 });
  gs.timer = setTimeout(() => {
    // Force any unplayed player to play random card
    for (let i = 0; i < 2; i++) {
      if (!gs.played[i] && gs.hands[i].length > 0) {
        gs.played[i] = gs.hands[i][Math.floor(Math.random() * gs.hands[i].length)];
        send(lobby.players[i].ws, { type: 'auto_played', card: gs.played[i] });
      }
    }
    resolveRound(lobby);
  }, 20000);
}

function resolveRound(lobby) {
  const gs = lobby.gameState;
  if (gs.timer) { clearTimeout(gs.timer); gs.timer = null; }

  const c1 = gs.played[0];
  const c2 = gs.played[1];

  if (!c1 || !c2) return; // shouldn't happen

  // Remove played cards from hands
  for (let i = 0; i < 2; i++) {
    const card = gs.played[i];
    gs.hands[i] = gs.hands[i].filter(c => c.id !== card.id);
    gs.usedCardIds.add(card.id);
  }

  const winner = determineWinner(c1, c2);
  if (winner === 0) gs.scores[0]++;
  else if (winner === 1) gs.scores[1]++;

  const histEntry = {
    round: gs.round,
    cards: [c1, c2],
    winner,
    scores: [...gs.scores],
  };
  gs.roundHistory.push(histEntry);

  // Broadcast reveal
  broadcast(lobby, {
    type: 'round_reveal',
    cards: [c1, c2],
    winner,
    scores: [...gs.scores],
    round: gs.round,
  });

  gs.played = [null, null];
  gs.round++;

  // Check if match is over
  setTimeout(() => checkMatchStatus(lobby), 3000);
}

function checkMatchStatus(lobby) {
  const gs = lobby.gameState;
  const totalRounds = gs.maxRounds;

  if (!gs.overtime && gs.round > totalRounds) {
    // Check for winner
    if (gs.scores[0] !== gs.scores[1]) {
      endMatch(lobby);
      return;
    }
    // Tie → overtime
    gs.overtime = true;
    gs.overtimeRound = 1;
    gs.roundCardsCount = getOvertimeCards(1);
  } else if (gs.overtime) {
    if (gs.scores[0] !== gs.scores[1]) {
      endMatch(lobby);
      return;
    }
    // Continue overtime
    gs.overtimeRound++;
    gs.roundCardsCount = getOvertimeCards(gs.overtimeRound);
  }

  // Deal new cards if needed for overtime
  if (gs.overtime) {
    dealOvertimeCards(lobby);
  }

  sendGameState(lobby);
  startRoundTimer(lobby);
}

function dealOvertimeCards(lobby) {
  const gs = lobby.gameState;
  const deck = createDeck();
  const available = deck.filter(c => !gs.usedCardIds.has(c.id));
  const shuffled = shuffle(available);
  const count = gs.roundCardsCount;
  gs.hands[0] = shuffled.slice(0, count);
  gs.hands[1] = shuffled.slice(count, count * 2);
}

function endMatch(lobby) {
  const gs = lobby.gameState;
  const winnerIdx = gs.scores[0] > gs.scores[1] ? 0 : 1;
  const loserIdx = 1 - winnerIdx;

  lobby.players[winnerIdx].wins = (lobby.players[winnerIdx].wins || 0) + 1;
  lobby.players[loserIdx].losses = (lobby.players[loserIdx].losses || 0) + 1;

  // Loss bonus calculation
  const losses = lobby.players[loserIdx].losses;
  let lossBonus = 0;
  if (losses === 1) lossBonus = 20;
  else if (losses === 2) lossBonus = 40;
  else if (losses === 3) lossBonus = 60;
  else lossBonus = 80;

  lobby.inMatch = false;

  lobby.players.forEach((p, i) => {
    send(p.ws, {
      type: 'match_end',
      winner: winnerIdx,
      scores: gs.scores,
      isWinner: i === winnerIdx,
      lossBonus: i === loserIdx ? lossBonus : 0,
    });
  });

  // Reset game state
  lobby.gameState = null;
  lobby.players.forEach(p => { p.ready = false; });
}

wss.on('connection', (ws) => {
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    switch (msg.type) {
      case 'create_lobby': {
        const code = generateCode();
        const name = (msg.name || 'Player1').slice(0, 16);
        lobbies[code] = {
          code,
          players: [{ ws, name, ready: false, wins: 0, losses: 0 }],
          inMatch: false,
          gameState: null,
        };
        playerLobby[ws] = code;
        send(ws, { type: 'lobby_created', code, playerIdx: 0, name });
        break;
      }

      case 'join_lobby': {
        const code = msg.code?.toUpperCase();
        const name = (msg.name || 'Player2').slice(0, 16);
        const lobby = lobbies[code];
        if (!lobby) { send(ws, { type: 'error', msg: 'Lobby not found' }); return; }
        if (lobby.players.length >= 2) { send(ws, { type: 'error', msg: 'Lobby full' }); return; }
        if (lobby.inMatch) { send(ws, { type: 'error', msg: 'Match in progress' }); return; }
        lobby.players.push({ ws, name, ready: false, wins: 0, losses: 0 });
        playerLobby[ws] = code;
        send(ws, { type: 'lobby_joined', code, playerIdx: 1, name });
        send(lobby.players[0].ws, { type: 'opponent_joined', name });
        broadcast(lobby, { type: 'lobby_update', players: lobby.players.map(p => p.name) });
        break;
      }

      case 'set_ready': {
        const code = playerLobby[ws];
        const lobby = lobbies[code];
        if (!lobby) return;
        const pidx = lobby.players.findIndex(p => p.ws === ws);
        if (pidx === -1) return;
        lobby.players[pidx].ready = true;
        broadcast(lobby, { type: 'player_ready', playerIdx: pidx });

        if (lobby.players.length === 2 && lobby.players.every(p => p.ready)) {
          lobby.inMatch = true;
          initMatch(lobby);
          broadcast(lobby, { type: 'match_start' });
          sendGameState(lobby);
          startRoundTimer(lobby);
        }
        break;
      }

      case 'play_card': {
        const code = playerLobby[ws];
        const lobby = lobbies[code];
        if (!lobby || !lobby.gameState) return;
        const gs = lobby.gameState;
        if (gs.phase === 'reveal') return;
        const pidx = lobby.players.findIndex(p => p.ws === ws);
        if (pidx === -1) return;
        if (gs.played[pidx]) return; // already played

        const card = gs.hands[pidx].find(c => c.id === msg.cardId);
        if (!card) return;

        gs.played[pidx] = card;
        send(ws, { type: 'card_played_ack', cardId: card.id });
        send(lobby.players[1 - pidx].ws, { type: 'opponent_played' });

        if (gs.played[0] && gs.played[1]) {
          resolveRound(lobby);
        }
        break;
      }

      case 'rematch': {
        const code = playerLobby[ws];
        const lobby = lobbies[code];
        if (!lobby) return;
        const pidx = lobby.players.findIndex(p => p.ws === ws);
        if (pidx === -1) return;
        lobby.players[pidx].wantsRematch = true;
        send(lobby.players[1 - pidx].ws, { type: 'opponent_rematch' });
        if (lobby.players.every(p => p.wantsRematch)) {
          lobby.players.forEach(p => { p.wantsRematch = false; p.ready = false; });
          lobby.inMatch = false;
          broadcast(lobby, { type: 'rematch_start' });
        }
        break;
      }
    }
  });

  ws.on('close', () => {
    const code = playerLobby[ws];
    if (!code) return;
    const lobby = lobbies[code];
    if (!lobby) return;
    const pidx = lobby.players.findIndex(p => p.ws === ws);
    if (pidx !== -1) {
      lobby.players.splice(pidx, 1);
      if (lobby.gameState?.timer) clearTimeout(lobby.gameState.timer);
      broadcast(lobby, { type: 'opponent_left' });
      if (lobby.players.length === 0) delete lobbies[code];
    }
    delete playerLobby[ws];
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Card Duel server running on http://localhost:${PORT}`);
});
