
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// Sirve archivos estáticos desde la carpeta actual (o cambiá a 'public' si usás subcarpeta)
app.use(express.static(__dirname));

const rooms = new Map();
let nextBotSeq = 1;

function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

function spawnBotForRoom(room, waveNum) {
  const angle = Math.random() * Math.PI * 2;
  const dist = 45 + Math.random() * 110;
  return {
    id: 'bot_' + (nextBotSeq++),
    x: Math.cos(angle) * dist,
    y: 0,
    z: Math.sin(angle) * dist,
    hp: 100 + (waveNum - 1) * 15,
    speed: 3.1 + Math.min(1.6, waveNum * 0.14),
    attackCd: 0
  };
}

function startWaveInRoom(room, waveNum) {
  room.wave = waveNum;
  room.bots = [];
  const count = Math.min(18, 6 + waveNum * 3);
  for (let i = 0; i < count; i++) {
    room.bots.push(spawnBotForRoom(room, waveNum));
  }
  io.to(room.code).emit('waveUpdate', { wave: room.wave });
  io.to(room.code).emit('botsSync', room.bots);
}

io.on('connection', (socket) => {
  let currentRoom = null;

  socket.on('createRoom', ({ name }, cb) => {
    const code = generateCode();
    const player = {
      id: socket.id,
      name: (name || 'Operador').slice(0, 16),
      x: 0, y: 0, z: 0, yaw: 0, pitch: 0, hp: 100
    };
    const room = {
      code,
      hostId: socket.id,
      started: false,
      wave: 0,
      players: new Map([[socket.id, player]]),
      bots: []
    };
    rooms.set(code, room);
    currentRoom = code;
    socket.join(code);
    cb && cb({ ok: true, id: socket.id, code, players: Array.from(room.players.values()) });
  });

  socket.on('joinRoom', ({ code, name }, cb) => {
    const cleanCode = (code || '').trim().toUpperCase();
    const room = rooms.get(cleanCode);
    if (!room) return cb && cb({ ok: false, error: 'La sala no existe.' });
    if (room.players.size >= 8) return cb && cb({ ok: false, error: 'La sala está llena (máx. 8).' });

    const player = {
      id: socket.id,
      name: (name || 'Operador').slice(0, 16),
      x: 0, y: 0, z: 0, yaw: 0, pitch: 0, hp: 100
    };
    room.players.set(socket.id, player);
    currentRoom = cleanCode;
    socket.join(cleanCode);

    const list = Array.from(room.players.values());
    cb && cb({ ok: true, id: socket.id, code: cleanCode, players: list });
    socket.to(cleanCode).emit('playerJoined', player);
    io.to(cleanCode).emit('roomPlayers', list);
    socket.emit('roomSnapshot', { players: list, started: room.started, wave: room.wave });
    if (room.started && room.bots.length > 0) {
      socket.emit('botsSync', room.bots);
    }
  });

  socket.on('startGame', (cb) => {
    if (!currentRoom) return;
    const room = rooms.get(currentRoom);
    if (!room) return;
    if (room.hostId !== socket.id) return cb && cb({ ok: false, error: 'Solo el anfitrión puede iniciar.' });
    room.started = true;
    io.to(room.code).emit('gameStarted');
    startWaveInRoom(room, 1);
    cb && cb({ ok: true });
  });

  socket.on('playerMove', (pos) => {
    if (!currentRoom) return;
    const room = rooms.get(currentRoom);
    const p = room && room.players.get(socket.id);
    if (!p) return;
    p.x = Number(pos.x) || 0;
    p.y = Number(pos.y) || 0;
    p.z = Number(pos.z) || 0;
    p.yaw = Number(pos.yaw) || 0;
    p.pitch = Number(pos.pitch) || 0;
    socket.to(room.code).emit('playerMoved', p);
  });

  socket.on('botDamage', ({ botId, damage }) => {
    if (!currentRoom) return;
    const room = rooms.get(currentRoom);
    if (!room) return;
    const bot = room.bots.find((b) => b.id === botId);
    if (!bot) return;
    const cleanDmg = Math.max(0, Math.min(250, Number(damage) || 0));
    bot.hp -= cleanDmg;
    if (bot.hp <= 0) {
      room.bots = room.bots.filter((b) => b.id !== botId);
      io.to(room.code).emit('botKilled', { botId, killerId: socket.id });
      io.to(room.code).emit('botsSync', room.bots);
    }
  });

  socket.on('playerHit', ({ targetId, damage }) => {
    if (!currentRoom || !targetId || targetId === socket.id) return;
    const room = rooms.get(currentRoom);
    if (!room || !room.started) return;
    const attacker = room.players.get(socket.id);
    const target = room.players.get(targetId);
    if (!attacker || !target || target.hp <= 0) return;

    const cleanDmg = Math.max(1, Math.min(150, Number(damage) || 0));
    target.hp = Math.max(0, target.hp - cleanDmg);
    io.to(targetId).emit('damagedByPlayer', {
      damage: cleanDmg,
      attackerId: socket.id,
      attackerName: attacker.name
    });
  });

  socket.on('playerDied', ({ killedBy }) => {
    if (!currentRoom) return;
    const room = rooms.get(currentRoom);
    if (!room) return;
    const victim = room.players.get(socket.id);
    if (!victim) return;
    victim.hp = 0;
    io.to(room.code).emit('playerEliminated', {
      victimId: socket.id,
      victimName: victim.name,
      killerName: killedBy || null
    });
  });

  socket.on('disconnect', () => {
    if (!currentRoom) return;
    const room = rooms.get(currentRoom);
    if (!room) return;
    room.players.delete(socket.id);
    socket.to(room.code).emit('playerLeft', socket.id);
    if (room.players.size === 0) {
      rooms.delete(room.code);
      return;
    }
    if (room.hostId === socket.id) {
      room.hostId = room.players.keys().next().value;
      io.to(room.code).emit('hostChanged', room.hostId);
    }
    io.to(room.code).emit('roomPlayers', Array.from(room.players.values()));
  });
});

// Simulación de bots en servidor (15 ticks/seg) persiguiendo al jugador más cercano
setInterval(() => {
  for (const room of rooms.values()) {
    if (!room.started) continue;
    const alivePlayers = Array.from(room.players.values()).filter((p) => p.hp > 0);
    if (alivePlayers.length === 0) continue;

    if (room.bots.length === 0 && room.wave > 0) {
      startWaveInRoom(room, room.wave + 1);
      continue;
    }

    const dt = 1 / 15;
    for (const bot of room.bots) {
      let nearest = null;
      let minDist = Infinity;
      for (const p of alivePlayers) {
        const d = Math.hypot(p.x - bot.x, p.z - bot.z);
        if (d < minDist) {
          minDist = d;
          nearest = p;
        }
      }
      if (!nearest) continue;

      if (minDist > 1.7) {
        const vx = ((nearest.x - bot.x) / minDist) * bot.speed * dt;
        const vz = ((nearest.z - bot.z) / minDist) * bot.speed * dt;
        bot.x = Math.max(-360, Math.min(360, bot.x + vx));
        bot.z = Math.max(-360, Math.min(360, bot.z + vz));
      }
    }

    io.to(room.code).emit('botsSync', room.bots);
  }
}, 1000 / 15);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('STRIKE OPS server escuchando en puerto', PORT));
