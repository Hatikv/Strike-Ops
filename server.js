const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
const rooms = new Map();
const MAX_PLAYERS = 8;

app.use(express.static(path.join(__dirname)));
app.get('/health', (_req, res) => res.json({ ok: true, game: 'STRIKE OPS', rooms: rooms.size }));
function cleanName(value) { return String(value || 'Jugador').replace(/[<>]/g, '').trim().slice(0, 16) || 'Jugador'; }
function publicPlayers(room) { return [...room.players.values()].map(p => ({ id:p.id, name:p.name, x:p.x, z:p.z, yaw:p.yaw })); }
function sendRoomPlayers(code) { const room=rooms.get(code); if(room) io.to(code).emit('roomPlayers', publicPlayers(room)); }
function makeCode() { const chars='ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let code; do { code=Array.from({length:5},()=>chars[Math.floor(Math.random()*chars.length)]).join(''); } while(rooms.has(code)); return code; }

io.on('connection', socket => {
  socket.on('createRoom', (data, callback) => {
    const code=makeCode();
    const room={ host:socket.id, started:false, players:new Map() };
    room.players.set(socket.id,{ id:socket.id, name:cleanName(data?.name), x:0, z:0, yaw:0 });
    rooms.set(code,room); socket.join(code); socket.data.room=code;
    callback?.({ok:true,code,id:socket.id,players:publicPlayers(room)});
  });

  socket.on('joinRoom', (data, callback) => {
    const code=String(data?.code||'').trim().toUpperCase(); const room=rooms.get(code);
    if(!room) return callback?.({ok:false,error:'No existe esa sala. Revisa el código.'});
    if(room.players.size>=MAX_PLAYERS) return callback?.({ok:false,error:'La sala está completa (8 jugadores).'});
    if(room.started) return callback?.({ok:false,error:'La partida ya comenzó. Crea otra sala.'});
    const player={id:socket.id,name:cleanName(data?.name),x:Math.random()*8-4,z:Math.random()*8-4,yaw:0};
    room.players.set(socket.id,player); socket.join(code); socket.data.room=code;
    callback?.({ok:true,code,id:socket.id,players:publicPlayers(room)});
    socket.emit('roomSnapshot',{players:publicPlayers(room).filter(p=>p.id!==socket.id),started:room.started});
    socket.to(code).emit('playerJoined',player); sendRoomPlayers(code);
  });

  socket.on('startGame',()=>{
    const code=socket.data.room, room=rooms.get(code); if(!room || room.host!==socket.id) return;
    room.started=true; io.to(code).emit('gameStarted');
  });

  socket.on('playerMove',data=>{
    const code=socket.data.room, room=rooms.get(code), p=room?.players.get(socket.id); if(!p) return;
    const x=Number(data?.x), z=Number(data?.z), yaw=Number(data?.yaw), pitch=Number(data?.pitch);
    if(![x,z,yaw,pitch].every(Number.isFinite)) return;
    p.x=Math.max(-118,Math.min(118,x)); p.z=Math.max(-118,Math.min(118,z)); p.yaw=yaw;
    socket.to(code).volatile.emit('playerMoved',{id:socket.id,name:p.name,x:p.x,z:p.z,yaw:p.yaw,pitch});
  });

  socket.on('disconnect',()=>{
    const code=socket.data.room, room=rooms.get(code); if(!room) return;
    room.players.delete(socket.id); socket.to(code).emit('playerLeft',socket.id);
    if(room.players.size===0) rooms.delete(code);
    else { if(room.host===socket.id) room.host=room.players.keys().next().value; sendRoomPlayers(code); }
  });
});

const PORT=process.env.PORT || 3000;
server.listen(PORT,()=>console.log(`STRIKE OPS listo en http://localhost:${PORT}`));
