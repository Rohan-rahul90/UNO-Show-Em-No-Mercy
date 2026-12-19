const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

const PORT = process.env.PORT || 3000;
const INDEX_HTML_PATH = path.join(__dirname, 'public', 'index.html');

// Serve index.html with Socket.IO client automatically injected
app.get('/', (req, res) => {
  try {
    let html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
    html = html.replace(
      '</head>',
      '  <script src="/socket.io/socket.io.js"></script>\n</head>'
    );
    res.type('html').send(html);
  } catch (err) {
    res.status(500).send('Unable to load game UI.');
  }
});

app.use(express.static(path.join(__dirname, 'public')));

// ==================== GAME CONSTANTS ====================
const COLORS = ['red', 'blue', 'green', 'yellow'];
const COLOR_LABELS = { red: 'RED', blue: 'BLUE', green: 'GREEN', yellow: 'YELLOW' };
const BOT_NAMES = ['Rohan', 'Priya', 'Kabir', 'Ananya', 'Vikram', 'Aarav', 'Neha', 'Siddharth', 'Meera'];
const rooms = new Map();
let globalCardUid = 1;

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function createDeck(deckMode = 'nomercy') {
  const deck = [];
  const add = (color, type, value, drawValue = 0) => {
    deck.push({ id: globalCardUid++, color, type, value, drawValue });
  };

  if (deckMode === 'classic') {
    for (const color of COLORS) {
      add(color, 'number', '0', 0);
      for (let n = 1; n <= 9; n++) {
        add(color, 'number', String(n), 0);
        add(color, 'number', String(n), 0);
      }
      for (let i = 0; i < 2; i++) add(color, 'draw2', '+2', 2);
      for (let i = 0; i < 2; i++) add(color, 'skip', '⊘', 0);
      for (let i = 0; i < 2; i++) add(color, 'reverse', '⇄', 0);
    }
    for (let i = 0; i < 4; i++) add('wild', 'wild', 'W', 0);
    for (let i = 0; i < 4; i++) add('wild', 'wild4', '+4', 4);
    return shuffle(deck);
  }

  // Official 168-card UNO Show 'Em No Mercy Deck
  for (const color of COLORS) {
    for (let n = 0; n <= 9; n++) {
      add(color, 'number', String(n), 0);
      add(color, 'number', String(n), 0);
    }
    for (let i = 0; i < 3; i++) add(color, 'draw2', '+2', 2);
    for (let i = 0; i < 2; i++) add(color, 'draw4', '+4', 4);
    for (let i = 0; i < 3; i++) add(color, 'skip', '⊘', 0);
    for (let i = 0; i < 2; i++) add(color, 'skipAll', '⊘⊘', 0);
    for (let i = 0; i < 3; i++) add(color, 'reverse', '⇄', 0);
    for (let i = 0; i < 3; i++) add(color, 'discardAll', 'ALL', 0);
  }
  for (let i = 0; i < 8; i++) add('wild', 'wildRev4', '⇄+4', 4);
  for (let i = 0; i < 4; i++) add('wild', 'wild6', '+6', 6);
  for (let i = 0; i < 4; i++) add('wild', 'wild10', '+10', 10);
  for (let i = 0; i < 8; i++) add('wild', 'wildRoulette', 'ROULETTE', 0);
  return shuffle(deck);
}

function generateRoomCode() {
  let code;
  do {
    code = String(Math.floor(1000 + Math.random() * 9000));
  } while (rooms.has(code));
  return code;
}

// ==================== ROOM ENGINE ====================
function clearRoomTimers(room) {
  if (room.turnTimerId) {
    clearTimeout(room.turnTimerId);
    room.turnTimerId = null;
  }
  if (room.aiTimerId) {
    clearTimeout(room.aiTimerId);
    room.aiTimerId = null;
  }
}

function activePlayers(room) {
  return room.players.filter(p => !p.eliminated);
}

function nextActiveIndex(room, fromIdx, steps = 1) {
  const n = room.players.length;
  let idx = fromIdx;
  let moved = 0;
  let guard = 0;
  while (moved < steps && guard < n * 4) {
    idx = (idx + room.direction + n) % n;
    if (!room.players[idx].eliminated) moved++;
    guard++;
  }
  return idx;
}

function topDiscard(room) {
  return room.discardPile[room.discardPile.length - 1] || null;
}

function drawOne(room) {
  if (room.drawPile.length === 0) {
    const top = room.discardPile.pop();
    const recycled = [...room.discardPile, ...room.asidePile];
    room.discardPile = top ? [top] : [];
    room.asidePile = [];
    if (recycled.length === 0) return null;
    room.drawPile = shuffle(recycled);
    emitBanner(room, 'Deck Reshuffled!', 'default');
  }
  return room.drawPile.pop() || null;
}

function canPlayCard(room, card) {
  if (room.status !== 'playing') return false;
  if (room.pendingDraw > 0) {
    if (!room.rules.stacking) return false;
    return card.drawValue > 0 && card.drawValue >= room.lastDrawValue;
  }
  if (card.color === 'wild') return true;
  if (card.color === room.activeColor) return true;
  const top = topDiscard(room);
  if (!top) return true;
  if (card.type === 'number' && top.type === 'number' && card.value === top.value) return true;
  if (card.type !== 'number' && card.type === top.type) return true;
  return false;
}

function emitBanner(room, text, variant = 'default') {
  io.to(room.code).emit('game_banner', { text, variant });
}

function getSpokenCardText(card, chosenColor = null, sevenZeroOn = false) {
  const colorMap = { red: 'Red', blue: 'Blue', green: 'Green', yellow: 'Yellow' };
  const cName = colorMap[card.color] || (chosenColor ? colorMap[chosenColor] : '');
  if (card.type === 'number') {
    if (sevenZeroOn && card.value === '7') return `${cName} 7! Swap!`;
    if (sevenZeroOn && card.value === '0') return `${cName} 0! Pass hands!`;
    return `${cName} ${card.value}`;
  }
  if (card.type === 'draw2') return `${cName} Plus 2!`;
  if (card.type === 'draw4') return `${cName} Plus 4!`;
  if (card.type === 'skip') return `${cName} Skip!`;
  if (card.type === 'skipAll') return `${cName} Skip Everyone!`;
  if (card.type === 'reverse') return `${cName} Reverse!`;
  if (card.type === 'discardAll') return `${cName} Discard All!`;
  if (card.type === 'wild') return chosenColor ? `Wild! ${colorMap[chosenColor]}!` : 'Wild Card!';
  if (card.type === 'wild4') return 'Wild Plus 4!';
  if (card.type === 'wildRev4') return 'Wild Reverse Plus 4!';
  if (card.type === 'wild6') return 'Wild Plus 6! No Mercy!';
  if (card.type === 'wild10') return 'Wild Plus 10! Brutal!';
  if (card.type === 'wildRoulette') return 'Wild Color Roulette!';
  return card.value || 'Card';
}

function emitSpoken(room, text, sfx = 'play') {
  io.to(room.code).emit('card_spoken', { text, sfx });
}

function broadcastRoom(room) {
  const top = topDiscard(room);
  const publicPlayers = room.players.map((p, idx) => ({
    seat: idx,
    id: p.id,
    name: p.name,
    isAI: p.isAI,
    isHost: p.id === room.hostId,
    team: p.team,
    cardCount: p.hand.length,
    eliminated: p.eliminated,
    saidUno: p.saidUno
  }));

  room.players.forEach((p, idx) => {
    if (p.isAI || !p.socketId) return;
    io.to(p.socketId).emit('room_state', {
      code: room.code,
      status: room.status,
      rules: room.rules,
      mySeat: idx,
      players: publicPlayers,
      myHand: p.hand,
      topCard: top,
      activeColor: room.activeColor,
      direction: room.direction,
      currentIdx: room.currentIdx,
      deckCount: room.drawPile.length,
      pendingDraw: room.pendingDraw,
      hasDrawnThisTurn: Boolean(room.hasDrawnThisTurn),
      lastDrawValue: room.lastDrawValue,
      turnDeadline: room.turnDeadline,
      pendingPrompt: room.pendingPrompt && room.pendingPrompt.targetSeat === idx ? room.pendingPrompt : null,
      winnerInfo: room.winnerInfo || null
    });
  });
}

function checkMercy(room, player) {
  const limit = room.rules.mercyLimit;
  if (limit > 0 && !player.eliminated && player.hand.length >= limit) {
    player.eliminated = true;
    room.asidePile.push(...player.hand);
    player.hand = [];
    emitBanner(room, `💀 ${player.name} HIT ${limit}+ CARDS — KNOCKED OUT!`, 'danger');
    emitSpoken(room, `${player.name} knocked out!`, 'knockout');
    const alive = activePlayers(room);
    if (room.rules.teamMode === '2v2') {
      const teamsAlive = new Set(alive.map(p => p.team));
      if (teamsAlive.size === 1 && alive.length > 0) {
        const winTeam = alive[0].team;
        finishGame(room, alive[0], `Team ${winTeam} wins — opposing team knocked out!`);
        return true;
      }
    } else if (alive.length === 1) {
      finishGame(room, alive[0], 'Last player standing — Mercy Rule victory!');
      return true;
    }
    return true;
  }
  return false;
}

function finishGame(room, winner, reason) {
  clearRoomTimers(room);
  room.status = 'finished';
  room.pendingPrompt = null;
  room.turnDeadline = null;
  room.winnerInfo = {
    winnerName: room.rules.teamMode === '2v2' ? `Team ${winner.team} (${winner.name})` : winner.name,
    winnerTeam: winner.team,
    reason,
    standings: room.players.map(p => ({
      name: p.name,
      team: p.team,
      eliminated: p.eliminated,
      cardCount: p.hand.length,
      isWinner: room.rules.teamMode === '2v2' ? p.team === winner.team : p.id === winner.id
    }))
  };
  broadcastRoom(room);
}

function startTurnTimer(room) {
  clearRoomTimers(room);
  if (room.status !== 'playing') return;
  const cur = room.players[room.currentIdx];
  if (!cur || cur.eliminated) return;

  if (cur.isAI) {
    room.turnDeadline = null;
    broadcastRoom(room);
    room.aiTimerId = setTimeout(() => runBotTurn(room), 900);
    return;
  }

  const sec = room.rules.turnTimer || 0;
  if (sec > 0) {
    room.turnDeadline = Date.now() + sec * 1000;
    room.turnTimerId = setTimeout(() => handleTurnTimeout(room), sec * 1000);
  } else {
    room.turnDeadline = null;
  }
  broadcastRoom(room);
}

function handleTurnTimeout(room) {
  if (room.status !== 'playing') return;
  // Auto-resolve pending prompt if timed out
  if (room.pendingPrompt) {
    const prompt = room.pendingPrompt;
    room.pendingPrompt = null;
    if (prompt.type === 'color' || prompt.type === 'roulette') {
      const p = room.players[prompt.targetSeat];
      prompt.resolve(pickBestColor(p));
    } else if (prompt.type === 'swap') {
      const others = activePlayers(room).filter(x => x.seat !== prompt.targetSeat);
      if (others[0]) prompt.resolve(others[0].seat);
    }
    return;
  }
  const idx = room.currentIdx;
  const cur = room.players[idx];
  emitBanner(room, `⏱️ ${cur.name} timed out — auto-move!`, 'default');
  if (room.pendingDraw > 0) {
    takeStack(room, idx);
  } else {
    drawForPlayer(room, idx);
  }
}

function advanceTurn(room, steps = 1) {
  if (room.status !== 'playing') return;
  const alive = activePlayers(room);
  if (alive.length <= 1) {
    if (alive[0]) finishGame(room, alive[0], 'Last player standing!');
    return;
  }
  room.hasDrawnThisTurn = false;
  room.currentIdx = nextActiveIndex(room, room.currentIdx, steps);
  startTurnTimer(room);
}

function pickBestColor(player) {
  const counts = { red: 0, blue: 0, green: 0, yellow: 0 };
  (player.hand || []).forEach(c => {
    if (counts[c.color] !== undefined) counts[c.color]++;
  });
  return COLORS.slice().sort((a, b) => counts[b] - counts[a])[0];
}

function performSwap(room, seatA, seatB) {
  const a = room.players[seatA];
  const b = room.players[seatB];
  const tmp = a.hand;
  a.hand = b.hand;
  b.hand = tmp;
  a.saidUno = a.hand.length === 1;
  b.saidUno = b.hand.length === 1;
  emitBanner(room, `🔄 ${a.name} swapped hands with ${b.name}!`, 'purple');
}

function playCardServer(room, seatIdx, cardId) {
  if (room.status !== 'playing' || room.pendingPrompt) return;
  if (seatIdx !== room.currentIdx) return;
  const player = room.players[seatIdx];
  const pos = player.hand.findIndex(c => c.id === cardId);
  if (pos === -1) return;
  const card = player.hand[pos];
  if (!canPlayCard(room, card)) return;

  clearRoomTimers(room);
  player.hand.splice(pos, 1);
  room.discardPile.push(card);
  const sfxKind = (card.drawValue >= 4 || card.type === 'wildRoulette') ? 'brutal'
    : (card.type === 'skipAll' || card.type === 'discardAll') ? 'crazy'
    : (card.value === '7' || card.value === '0') ? 'swap' : 'play';
  emitSpoken(room, getSpokenCardText(card, null, Boolean(room.rules.sevenZero)), sfxKind);

  let extraDiscarded = 0;
  if (card.type === 'discardAll') {
    const same = player.hand.filter(c => c.color === card.color);
    extraDiscarded = same.length;
    if (extraDiscarded > 0) {
      player.hand = player.hand.filter(c => c.color !== card.color);
      const top = room.discardPile.pop();
      room.discardPile.push(...same, top);
    }
  }

  if (card.color !== 'wild') {
    room.activeColor = card.color;
  }

  // Immediate win check
  if (player.hand.length === 0) {
    finishGame(room, player, `${player.name} emptied their hand!`);
    return;
  }

  // UNO check (Catchable if forgotten!)
  if (player.hand.length === 1) {
    if (player.isAI) {
      // Bots mostly yell UNO, but occasionally forget (20%) so humans can CATCH them!
      if (Math.random() < 0.8) {
        player.saidUno = true;
        emitBanner(room, `📢 ${player.name} yelled UNO!`, 'gold');
        emitSpoken(room, 'UNO!', 'uno');
      } else {
        player.saidUno = false;
      }
    } else if (player.saidUno) {
      emitBanner(room, `📢 ${player.name} called UNO!`, 'gold');
      emitSpoken(room, 'UNO!', 'uno');
    } else {
      player.saidUno = false;
      emitBanner(room, `⚠️ ${player.name} has 1 card — CATCH THEM!`, 'danger');
    }
  } else {
    player.saidUno = false;
  }

  // Special effects
  if (card.type === 'discardAll') {
    emitBanner(room, `${player.name} Discarded All ${COLOR_LABELS[card.color]} (${extraDiscarded + 1})!`, 'gold');
    advanceTurn(room, 1);
    return;
  }

  if (card.type === 'skip') {
    const skipped = room.players[nextActiveIndex(room, seatIdx, 1)];
    emitBanner(room, `${skipped.name} Skipped!`, 'default');
    advanceTurn(room, 2);
    return;
  }

  if (card.type === 'skipAll') {
    emitBanner(room, `${player.name} Skipped EVERYONE — Play Again!`, 'gold');
    startTurnTimer(room);
    return;
  }

  if (card.type === 'reverse') {
    room.direction *= -1;
    if (activePlayers(room).length === 2) {
      emitBanner(room, `Reverse! ${player.name} Plays Again!`, 'default');
      startTurnTimer(room);
    } else {
      emitBanner(room, 'Direction Reversed!', 'default');
      advanceTurn(room, 1);
    }
    return;
  }

  if (card.type === 'draw2' || card.type === 'draw4') {
    room.pendingDraw += card.drawValue;
    room.lastDrawValue = card.drawValue;
    emitBanner(room, `⚡ STACK: +${room.pendingDraw} CARDS!`, 'danger');
    advanceTurn(room, 1);
    return;
  }

  if (room.rules.sevenZero && card.type === 'number' && card.value === '0') {
    const alive = activePlayers(room);
    if (alive.length >= 2) {
      const seats = [];
      let ptr = seatIdx;
      for (let i = 0; i < alive.length; i++) {
        seats.push(ptr);
        ptr = nextActiveIndex(room, ptr, 1);
      }
      const hands = seats.map(s => room.players[s].hand);
      for (let i = 0; i < seats.length; i++) {
        const target = seats[(i + 1) % seats.length];
        room.players[target].hand = hands[i];
        room.players[target].saidUno = room.players[target].hand.length === 1;
      }
      emitBanner(room, `🌀 0's PASS! Everyone Rotated Hands!`, 'purple');
    }
    advanceTurn(room, 1);
    return;
  }

  if (room.rules.sevenZero && card.type === 'number' && card.value === '7') {
    const others = room.players.map((p, idx) => ({ ...p, seat: idx })).filter(p => !p.eliminated && p.seat !== seatIdx);
    if (others.length === 1) {
      performSwap(room, seatIdx, others[0].seat);
      advanceTurn(room, 1);
      return;
    }
    if (player.isAI) {
      const target = others.slice().sort((a, b) => a.hand.length - b.hand.length)[0];
      performSwap(room, seatIdx, target.seat);
      advanceTurn(room, 1);
      return;
    }
    room.pendingPrompt = {
      type: 'swap',
      targetSeat: seatIdx,
      options: others.map(o => ({ seat: o.seat, name: o.name, cardCount: o.hand.length })),
      resolve: (chosenSeat) => {
        performSwap(room, seatIdx, chosenSeat);
        advanceTurn(room, 1);
      }
    };
    startTurnTimer(room);
    return;
  }

  // Wild cards
  if (card.type === 'wild' || card.type === 'wild4' || card.type === 'wild6' || card.type === 'wild10' || card.type === 'wildRev4') {
    if (card.drawValue > 0) {
      room.pendingDraw += card.drawValue;
      room.lastDrawValue = card.drawValue;
    }
    const afterColor = (chosenColor) => {
      room.activeColor = chosenColor;
      if (card.type === 'wildRev4') {
        room.direction *= -1;
        if (activePlayers(room).length === 2) {
          emitBanner(room, `🔄 WILD REV +4 Bounces Back (+${room.pendingDraw}) — ${COLOR_LABELS[chosenColor]}!`, 'danger');
          startTurnTimer(room);
          return;
        }
        emitBanner(room, `🔄 WILD REV +4! Stack: +${room.pendingDraw} (${COLOR_LABELS[chosenColor]})`, 'danger');
      } else if (card.drawValue > 0) {
        emitBanner(room, `🔥 WILD +${card.drawValue}! Stack: +${room.pendingDraw} (${COLOR_LABELS[chosenColor]})`, 'danger');
      } else {
        emitBanner(room, `🎨 Color changed to ${COLOR_LABELS[chosenColor]}!`, 'default');
      }
      advanceTurn(room, 1);
    };

    if (player.isAI) {
      afterColor(pickBestColor(player));
    } else {
      room.pendingPrompt = {
        type: 'color',
        targetSeat: seatIdx,
        title: 'Choose Active Color',
        subtitle: card.drawValue > 0 ? `Stack is +${room.pendingDraw}! Pick a color:` : 'Pick the next color:',
        resolve: afterColor
      };
      startTurnTimer(room);
    }
    return;
  }

  if (card.type === 'wildRoulette') {
    const victimSeat = nextActiveIndex(room, seatIdx, 1);
    const victim = room.players[victimSeat];
    const runRoulette = (chosenColor) => {
      room.activeColor = chosenColor;
      const drawn = [];
      let found = false;
      let guard = 0;
      while (!found && guard < 60) {
        const c = drawOne(room);
        if (!c) break;
        drawn.push(c);
        if (c.color === chosenColor) found = true;
        guard++;
      }
      victim.hand.push(...drawn);
      victim.saidUno = false;
      emitBanner(room, `🎰 ${victim.name} picked ${COLOR_LABELS[chosenColor]} & drew ${drawn.length} cards!`, 'danger');
      const elim = checkMercy(room, victim);
      if (room.status !== 'playing') return;
      advanceTurn(room, elim ? 1 : 2);
    };

    if (victim.isAI) {
      runRoulette(pickBestColor(victim));
    } else {
      room.pendingPrompt = {
        type: 'roulette',
        targetSeat: victimSeat,
        title: '🎰 Color Roulette!',
        subtitle: 'Pick a color — you draw until you reveal that color!',
        resolve: runRoulette
      };
      startTurnTimer(room);
    }
    return;
  }

  advanceTurn(room, 1);
}

function takeStack(room, seatIdx) {
  if (room.status !== 'playing' || seatIdx !== room.currentIdx) return;
  clearRoomTimers(room);
  const player = room.players[seatIdx];
  const n = room.pendingDraw;
  room.pendingDraw = 0;
  room.lastDrawValue = 0;
  for (let i = 0; i < n; i++) {
    const c = drawOne(room);
    if (c) player.hand.push(c);
  }
  player.saidUno = false;
  emitBanner(room, `${player.name} took +${n} cards!`, 'danger');
  checkMercy(room, player);
  if (room.status !== 'playing') return;
  advanceTurn(room, 1);
}

function drawForPlayer(room, seatIdx) {
  if (room.status !== 'playing' || seatIdx !== room.currentIdx) return;
  if (room.pendingDraw > 0) {
    takeStack(room, seatIdx);
    return;
  }
  clearRoomTimers(room);
  const player = room.players[seatIdx];

  if (room.hasDrawnThisTurn && !player.isAI) {
    emitBanner(room, 'Play your drawn card or tap Pass!', 'default');
    return;
  }
  if (room.rules.drawUntilPlayable) {
    let drawn = 0;
    let playableCard = null;
    while (drawn < 30) {
      const c = drawOne(room);
      if (!c) break;
      player.hand.push(c);
      player.saidUno = false;
      drawn++;
      if (checkMercy(room, player)) {
        if (room.status !== 'playing') return;
        advanceTurn(room, 1);
        return;
      }
      if (canPlayCard(room, c)) {
        playableCard = c;
        break;
      }
    }
    emitBanner(room, `${player.name} drew ${drawn} card${drawn > 1 ? 's' : ''}!`, 'default');
    if (playableCard && player.isAI) {
      playCardServer(room, seatIdx, playableCard.id);
    } else if (playableCard) {
      room.hasDrawnThisTurn = true;
      startTurnTimer(room);
    } else {
      advanceTurn(room, 1);
    }
  } else {
    // Default: Draw strictly 1 card!
    const c = drawOne(room);
    if (c) {
      player.hand.push(c);
      player.saidUno = false;
      if (checkMercy(room, player)) {
        if (room.status !== 'playing') return;
        advanceTurn(room, 1);
        return;
      }
      if (canPlayCard(room, c)) {
        if (player.isAI) {
          playCardServer(room, seatIdx, c.id);
          return;
        }
        room.hasDrawnThisTurn = true;
        emitBanner(room, `${player.name} drew 1 playable card!`, 'default');
        startTurnTimer(room);
        return;
      }
    }
    emitBanner(room, `${player.name} drew 1 card.`, 'default');
    advanceTurn(room, 1);
  }
}

function runBotTurn(room) {
  if (room.status !== 'playing') return;
  const idx = room.currentIdx;
  const bot = room.players[idx];
  if (!bot || !bot.isAI || bot.eliminated) return;

  const playable = bot.hand.filter(c => canPlayCard(room, c));
  if (room.pendingDraw > 0) {
    if (playable.length > 0) {
      playable.sort((a, b) => a.drawValue - b.drawValue);
      playCardServer(room, idx, playable[0].id);
    } else {
      takeStack(room, idx);
    }
    return;
  }
  if (playable.length === 0) {
    drawForPlayer(room, idx);
    return;
  }
  playable.sort((a, b) => (b.drawValue || 0) - (a.drawValue || 0));
  playCardServer(room, idx, playable[0].id);
}

// ==================== SOCKET.IO EVENTS ====================
io.on('connection', (socket) => {
  socket.on('create_room', ({ name, rules }) => {
    const code = generateRoomCode();
    const playerName = (name || 'Host').trim().slice(0, 16) || 'Host';
    const room = {
      code,
      hostId: socket.id,
      status: 'lobby',
      rules: {
        deckMode: rules?.deckMode === 'classic' ? 'classic' : 'nomercy',
        teamMode: rules?.teamMode === '2v2' ? '2v2' : 'ffa',
        stacking: rules?.stacking !== false,
        sevenZero: Boolean(rules?.sevenZero),
        mercyLimit: rules?.mercyLimit === 0 ? 0 : 50,
        drawUntilPlayable: Boolean(rules?.drawUntilPlayable),
        turnTimer: Number(rules?.turnTimer ?? 20),
        maxPlayers: Math.min(10, Math.max(2, Number(rules?.maxPlayers || 4)))
      },
      players: [{
        id: socket.id,
        socketId: socket.id,
        name: playerName,
        isAI: false,
        team: 1,
        hand: [],
        eliminated: false,
        saidUno: false
      }],
      drawPile: [],
      discardPile: [],
      asidePile: [],
      currentIdx: 0,
      direction: 1,
      activeColor: 'red',
      pendingDraw: 0,
      lastDrawValue: 0,
      pendingPrompt: null,
      hasDrawnThisTurn: false,
      turnDeadline: null,
      turnTimerId: null,
      aiTimerId: null,
      winnerInfo: null,
      chatHistory: [],
      voicePeers: new Set()
    };
    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;
    broadcastRoom(room);
  });

  socket.on('join_room', ({ code, name }) => {
    const cleanCode = String(code || '').trim();
    const room = rooms.get(cleanCode);
    if (!room) {
      socket.emit('room_error', 'Room code not found! Check the 4-digit code.');
      return;
    }
    if (room.status !== 'lobby') {
      socket.emit('room_error', 'Match already started in this room!');
      return;
    }
    if (room.players.length >= room.rules.maxPlayers) {
      socket.emit('room_error', 'Room is full!');
      return;
    }
    const playerName = (name || `Player ${room.players.length + 1}`).trim().slice(0, 16);
    room.players.push({
      id: socket.id,
      socketId: socket.id,
      name: playerName,
      isAI: false,
      team: (room.players.length % 2) + 1,
      hand: [],
      eliminated: false,
      saidUno: false
    });
    socket.join(cleanCode);
    socket.data.roomCode = cleanCode;
    broadcastRoom(room);
  });

  socket.on('add_bot', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id || room.status !== 'lobby') return;
    if (room.players.length >= room.rules.maxPlayers) return;
    const botIdx = room.players.filter(p => p.isAI).length;
    room.players.push({
      id: `bot_${Date.now()}_${botIdx}`,
      socketId: null,
      name: `${BOT_NAMES[botIdx % BOT_NAMES.length]} (Bot)`,
      isAI: true,
      team: (room.players.length % 2) + 1,
      hand: [],
      eliminated: false,
      saidUno: false
    });
    broadcastRoom(room);
  });

  socket.on('start_room_game', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return;
    // In 2v2, auto-fill to 4 players with bots if needed
    if (room.rules.teamMode === '2v2') {
      while (room.players.length < 4) {
        const botIdx = room.players.filter(p => p.isAI).length;
        room.players.push({
          id: `bot_${Date.now()}_${botIdx}`,
          socketId: null,
          name: `${BOT_NAMES[botIdx % BOT_NAMES.length]} (Bot)`,
          isAI: true,
          team: (room.players.length % 2) + 1,
          hand: [],
          eliminated: false,
          saidUno: false
        });
      }
    }
    if (room.players.length < 2) {
      socket.emit('room_error', 'Need at least 2 players (or tap Add Bot)!');
      return;
    }

    clearRoomTimers(room);
    room.status = 'playing';
    room.direction = 1;
    room.pendingDraw = 0;
    room.lastDrawValue = 0;
    room.pendingPrompt = null;
    room.winnerInfo = null;
    room.asidePile = [];
    room.discardPile = [];
    room.drawPile = createDeck(room.rules.deckMode);

    room.players.forEach((p, idx) => {
      p.team = (idx % 2) + 1;
      p.eliminated = false;
      p.saidUno = false;
      p.hand = [];
      for (let c = 0; c < 7; c++) p.hand.push(drawOne(room));
    });

    let first = drawOne(room);
    let guard = 0;
    while (first && first.type !== 'number' && guard < 100) {
      room.drawPile.unshift(first);
      first = drawOne(room);
      guard++;
    }
    room.discardPile.push(first);
    room.activeColor = first.color;
    room.currentIdx = 0;

    emitBanner(room, 'Live Match Started — Show No Mercy!', 'gold');
    startTurnTimer(room);
  });

  socket.on('play_card', ({ cardId }) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const seat = room.players.findIndex(p => p.socketId === socket.id);
    if (seat !== -1) playCardServer(room, seat, cardId);
  });

  socket.on('draw_card', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const seat = room.players.findIndex(p => p.socketId === socket.id);
    if (seat !== -1) drawForPlayer(room, seat);
  });

  socket.on('pass_turn', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.status !== 'playing' || !room.hasDrawnThisTurn) return;
    const seat = room.players.findIndex(p => p.socketId === socket.id);
    if (seat !== room.currentIdx) return;
    emitBanner(room, `${room.players[seat].name} passed turn.`, 'default');
    advanceTurn(room, 1);
  });

  socket.on('take_stack', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const seat = room.players.findIndex(p => p.socketId === socket.id);
    if (seat !== -1) takeStack(room, seat);
  });

  socket.on('call_uno', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.status !== 'playing') return;
    const seat = room.players.findIndex(p => p.socketId === socket.id);
    if (seat === -1) return;
    const p = room.players[seat];
    if (p.hand.length <= 2) {
      p.saidUno = true;
      emitBanner(room, `📢 ${p.name} yelled UNO!`, 'gold');
      emitSpoken(room, 'UNO!', 'uno');
      broadcastRoom(room);
    }
  });

  socket.on('catch_uno', ({ targetSeat }) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.status !== 'playing') return;
    const catcherSeat = room.players.findIndex(p => p.socketId === socket.id);
    if (catcherSeat === -1 || catcherSeat === targetSeat) return;
    const target = room.players[targetSeat];
    if (!target || target.eliminated || target.hand.length !== 1 || target.saidUno) return;
    const catcher = room.players[catcherSeat];
    for (let i = 0; i < 10; i++) {
      const c = drawOne(room);
      if (c) target.hand.push(c);
    }
    target.saidUno = false;
    emitBanner(room, `🚨 ${catcher.name} CAUGHT ${target.name}! (+10 Cards)`, 'danger');
    emitSpoken(room, `Caught! ${target.name} draws 10!`, 'brutal');
    checkMercy(room, target);
    broadcastRoom(room);
  });

  socket.on('prompt_response', ({ value }) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.pendingPrompt) return;
    const seat = room.players.findIndex(p => p.socketId === socket.id);
    if (seat !== room.pendingPrompt.targetSeat) return;
    const prompt = room.pendingPrompt;
    room.pendingPrompt = null;
    clearRoomTimers(room);
    prompt.resolve(value);
  });

  socket.on('send_emote', ({ emote }) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const seat = room.players.findIndex(p => p.socketId === socket.id);
    if (seat === -1) return;
    io.to(room.code).emit('player_emote', {
      seat,
      name: room.players[seat].name,
      emote: String(emote || '').slice(0, 20)
    });
  });

  // ==================== LIVE TEXT CHAT ====================
  socket.on('chat_send', ({ text }) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const seat = room.players.findIndex(p => p.socketId === socket.id);
    if (seat === -1) return;
    const clean = String(text || '').trim().slice(0, 240);
    if (!clean) return;
    const msg = {
      id: Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      seat,
      name: room.players[seat].name,
      text: clean,
      ts: Date.now()
    };
    room.chatHistory.push(msg);
    if (room.chatHistory.length > 60) room.chatHistory.shift();
    io.to(room.code).emit('chat_message', msg);
  });

  socket.on('chat_history_request', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    socket.emit('chat_history', room.chatHistory);
  });

  // ==================== WEBRTC VOICE CHAT SIGNALING ====================
  socket.on('voice_join', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const seat = room.players.findIndex(p => p.socketId === socket.id);
    if (seat === -1) return;
    const existingPeers = Array.from(room.voicePeers).filter(id => id !== socket.id);
    room.voicePeers.add(socket.id);
    socket.emit('voice_existing_peers', {
      peers: existingPeers.map(pid => {
        const p = room.players.find(x => x.socketId === pid);
        return { socketId: pid, name: p ? p.name : 'Player' };
      })
    });
    socket.to(room.code).emit('voice_peer_joined', {
      socketId: socket.id,
      name: room.players[seat].name
    });
    io.to(room.code).emit('voice_count', { count: room.voicePeers.size });
  });

  socket.on('voice_leave', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    if (room.voicePeers.delete(socket.id)) {
      socket.to(room.code).emit('voice_peer_left', { socketId: socket.id });
      io.to(room.code).emit('voice_count', { count: room.voicePeers.size });
    }
  });

  socket.on('voice_signal', ({ to, signal }) => {
    if (!to || !signal) return;
    io.to(to).emit('voice_signal', { from: socket.id, signal });
  });

  socket.on('disconnect', () => {
    const code = socket.data.roomCode;
    if (!code) return;
    const room = rooms.get(code);
    if (!room) return;
    if (room.voicePeers && room.voicePeers.delete(socket.id)) {
      socket.to(room.code).emit('voice_peer_left', { socketId: socket.id });
      io.to(room.code).emit('voice_count', { count: room.voicePeers.size });
    }
    const idx = room.players.findIndex(p => p.socketId === socket.id);
    if (idx === -1) return;

    if (room.status === 'lobby') {
      room.players.splice(idx, 1);
      if (room.players.filter(p => !p.isAI).length === 0) {
        clearRoomTimers(room);
        rooms.delete(code);
        return;
      }
      if (room.hostId === socket.id) {
        const nextHuman = room.players.find(p => !p.isAI);
        if (nextHuman) room.hostId = nextHuman.id;
      }
      broadcastRoom(room);
    } else {
      // Convert disconnected player to AI bot so the match continues seamlessly
      const p = room.players[idx];
      p.isAI = true;
      p.socketId = null;
      p.name = `${p.name} (Bot)`;
      emitBanner(room, `${p.name} took over!`, 'default');
      if (room.players.filter(x => !x.isAI).length === 0) {
        clearRoomTimers(room);
        rooms.delete(code);
        return;
      }
      if (room.currentIdx === idx) startTurnTimer(room);
      else broadcastRoom(room);
    }
  });
});

server.listen(PORT, () => {
  console.log(`UNO Show 'Em No Mercy Multiplayer Server running on http://localhost:${PORT}`);
});
