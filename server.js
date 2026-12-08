
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: { origin: '*' },
  pingInterval: 25000,
  pingTimeout: 20000
});

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 8;
const rooms = new Map();

app.use(express.static(__dirname));

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    game: 'STRIKE OPS',
    rooms: rooms.size,
    status: 'online'
  });
});

function cleanName(value) {
  return String(value || 'Operador')
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, 16) || 'Operador';
}

function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

  let code;

  do {
    code = Array.from(
      { length: 5 },
      () => chars[crypto.randomInt(chars.length)]
    ).join('');
  } while (rooms.has(code));

  return code;
}

function publicPlayers(room) {
  return [...room.players.values()].map(player => ({
    id: player.id,
    name: player.name,
    x: player.x,
    z: player.z,
    yaw: player.yaw
  }));
}

function sendRoomPlayers(code) {
  const room = rooms.get(code);

  if (room) {
    io.to(code).emit('roomPlayers', publicPlayers(room));
  }
}

function removePlayer(socket) {
  const code = socket.data.roomCode;

  if (!code) return;

  const room = rooms.get(code);

  socket.data.roomCode = null;

  if (!room) return;

  room.players.delete(socket.id);
  socket.to(code).emit('playerLeft', socket.id);

  if (room.players.size === 0) {
    rooms.delete(code);
    console.log(`Sala ${code} eliminada`);
    return;
  }

  if (room.host === socket.id) {
    room.host = room.players.keys().next().value;
    io.to(code).emit('hostChanged', room.host);
  }

  sendRoomPlayers(code);
}

io.on('connection', socket => {
  console.log('Jugador conectado:', socket.id);

  socket.on('createRoom', (data, callback) => {
    if (socket.data.roomCode) {
      removePlayer(socket);
      socket.leaveAll();
    }

    const code = makeCode();

    const room = {
      host: socket.id,
      started: false,
      wave: 0,
      players: new Map()
    };

    room.players.set(socket.id, {
      id: socket.id,
      name: cleanName(data?.name),
      x: 0,
      z: 0,
      yaw: 0
    });

    rooms.set(code, room);

    socket.join(code);
    socket.data.roomCode = code;

    console.log(`Sala creada: ${code}`);

    callback?.({
      ok: true,
      code,
      id: socket.id,
      players: publicPlayers(room),
      started: room.started,
      wave: room.wave
    });
  });

  socket.on('joinRoom', (data, callback) => {
    const code = String(data?.code || '')
      .trim()
      .toUpperCase();

    const room = rooms.get(code);

    if (!room) {
      return callback?.({
        ok: false,
        error: 'No existe esa sala. Revisa el código.'
      });
    }

    if (room.players.has(socket.id)) {
      return callback?.({
        ok: true,
        code,
        id: socket.id,
        players: publicPlayers(room),
        started: room.started,
        wave: room.wave
      });
    }

    if (room.players.size >= MAX_PLAYERS) {
      return callback?.({
        ok: false,
        error: 'La sala está completa (8 jugadores).'
      });
    }

    if (socket.data.roomCode) {
      removePlayer(socket);
      socket.leaveAll();
    }

    const player = {
      id: socket.id,
      name: cleanName(data?.name),
      x: Math.random() * 8 - 4,
      z: Math.random() * 8 - 4,
      yaw: 0
    };

    room.players.set(socket.id, player);

    socket.join(code);
    socket.data.roomCode = code;

    callback?.({
      ok: true,
      code,
      id: socket.id,
      players: publicPlayers(room),
      started: room.started,
      wave: room.wave
    });

    socket.emit('roomSnapshot', {
      players: publicPlayers(room).filter(
        p => p.id !== socket.id
      ),
      started: room.started,
      wave: room.wave
    });

    socket.to(code).emit('playerJoined', player);

    sendRoomPlayers(code);

    console.log(`${player.name} entró a ${code}`);
  });

  socket.on('startGame', callback => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);

    if (!room) {
      return callback?.({
        ok: false,
        error: 'No existe una sala activa.'
      });
    }

    if (room.host !== socket.id) {
      return callback?.({
        ok: false,
        error: 'Solo el anfitrión puede iniciar.'
      });
    }

    if (room.started) {
      return callback?.({
        ok: true,
        alreadyStarted: true
      });
    }

    room.started = true;

    io.to(code).emit('gameStarted');

    callback?.({ ok: true });

    console.log(`Partida iniciada: ${code}`);
  });

  // La oleada oficial la comunica únicamente el anfitrión.
  socket.on('waveUpdate', data => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    const nextWave = Number(data?.wave);

    if (!room || !room.started || room.host !== socket.id) return;
    if (!Number.isInteger(nextWave) || nextWave < 1) return;
    if (nextWave < room.wave) return;

    room.wave = nextWave;
    io.to(code).emit('waveUpdate', { wave: room.wave });
  });

  socket.on('playerMove', data => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    const player = room?.players.get(socket.id);

    if (!player) return;

    const x = Number(data?.x);
    const z = Number(data?.z);
    const yaw = Number(data?.yaw);
    const pitch = Number(data?.pitch);

    if (![x, z, yaw, pitch].every(Number.isFinite)) {
      return;
    }

    player.x = Math.max(-118, Math.min(118, x));
    player.z = Math.max(-118, Math.min(118, z));
    player.yaw = yaw;

    socket.to(code).volatile.emit('playerMoved', {
      id: socket.id,
      name: player.name,
      x: player.x,
      z: player.z,
      yaw: player.yaw,
      pitch
    });
  });

  socket.on('leaveRoom', () => {
    const code = socket.data.roomCode;

    removePlayer(socket);

    if (code) socket.leave(code);
  });

  socket.on('disconnect', () => {
    removePlayer(socket);
    console.log('Jugador desconectado:', socket.id);
  });
});

app.use((req, res) => {
  res.status(404).send('STRIKE OPS: recurso no encontrado');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`STRIKE OPS activo en puerto ${PORT}`);
});
