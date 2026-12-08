const socket = io();
const $ = (id) => document.getElementById(id);

const roomInput = $("roomCode");
const connectBtn = $("connectBtn");
const disconnectBtn = $("disconnectBtn");
const shareBtn = $("shareBtn");
const stopShareBtn = $("stopShareBtn");
const displayGrid = $("displayGrid");
const emptyState = $("emptyState");
const peers = new Map();

let joined = false;
let localStream = null;
let toastTimer;

function toast(message) {
  const el = $("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 3200);
}

function setStatus(online, label) {
  $("connectionStatus").textContent = label;
  $("connectionStatus").parentElement.classList.toggle("online", online);
}

function refreshUI() {
  $("peerCount").textContent = peers.size;
  emptyState.style.display = peers.size ? "none" : "flex";
  shareBtn.disabled = !joined || peers.size === 0 || !!localStream;
  stopShareBtn.disabled = !localStream;
  disconnectBtn.disabled = !joined;
  connectBtn.disabled = joined;
  roomInput.disabled = joined;
  $("fullscreenBtn").disabled = peers.size === 0;
}

function createPeer(peerId, shouldOffer) {
  if (peers.has(peerId)) return peers.get(peerId);

  const card = document.createElement("article");
  card.className = "display-card";
  card.innerHTML = `
    <div class="display-head"><span>Remote device</span><span>● CONNECTING</span></div>
    <video autoplay playsinline controls></video>
  `;
  displayGrid.appendChild(card);

  const video = card.querySelector("video");
  const status = card.querySelector(".display-head span:last-child");
  const pc = new RTCPeerConnection({
    iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
  });

  const videoTransceiver = pc.addTransceiver("video", { direction: "sendrecv" });
  const audioTransceiver = pc.addTransceiver("audio", { direction: "sendrecv" });

  const peer = { pc, card, video, status, videoSender: videoTransceiver.sender, audioSender: audioTransceiver.sender };
  peers.set(peerId, peer);
  refreshUI();

  pc.ontrack = (event) => {
    let stream = event.streams && event.streams[0];
    if (!stream) {
      stream = video.srcObject || new MediaStream();
      if (!stream.getTracks().some(track => track.id === event.track.id)) stream.addTrack(event.track);
    }
    video.srcObject = stream;
    video.play().catch(() => {});
    status.textContent = "● LIVE";
  };

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      socket.emit("signal", { to: peerId, data: { candidate: event.candidate } });
    }
  };

  pc.onconnectionstatechange = () => {
    const state = pc.connectionState;
    status.textContent = state === "connected" ? "● CONNECTED" : `● ${state.toUpperCase()}`;
    if (state === "failed" || state === "closed") removePeer(peerId);
  };

  if (shouldOffer) {
    pc.createOffer()
      .then(offer => pc.setLocalDescription(offer))
      .then(() => socket.emit("signal", { to: peerId, data: { description: pc.localDescription } }))
      .catch(err => toast("Gagal membuat koneksi: " + err.message));
  }

  return peer;
}

function removePeer(peerId) {
  const peer = peers.get(peerId);
  if (!peer) return;
  peer.pc.close();
  peer.card.remove();
  peers.delete(peerId);
  refreshUI();
}

async function handleSignal({ from, data }) {
  const peer = createPeer(from, false);
  try {
    if (data.description) {
      await peer.pc.setRemoteDescription(data.description);
      if (data.description.type === "offer") {
        const answer = await peer.pc.createAnswer();
        await peer.pc.setLocalDescription(answer);
        socket.emit("signal", { to: from, data: { description: peer.pc.localDescription } });
      }
    } else if (data.candidate) {
      await peer.pc.addIceCandidate(data.candidate);
    }
  } catch (err) {
    console.error(err);
    toast("Koneksi perangkat mengalami kendala.");
  }
}

connectBtn.addEventListener("click", () => {
  const room = roomInput.value.trim();
  if (!room) return toast("Masukkan kode ruangan terlebih dahulu.");
  if (!socket.connected) return toast("Server belum terhubung. Periksa server Node.js.");
  socket.emit("join-room", room);
});

disconnectBtn.addEventListener("click", () => {
  stopSharing();
  for (const id of [...peers.keys()]) removePeer(id);
  socket.disconnect();
  joined = false;
  setStatus(false, "OFFLINE");
  refreshUI();
  toast("Koneksi diputus. Muat ulang halaman untuk terhubung kembali.");
});

socket.on("connect", () => setStatus(false, "SERVER READY"));
socket.on("disconnect", () => {
  joined = false;
  setStatus(false, "OFFLINE");
  refreshUI();
});
socket.on("room-peers", (ids) => {
  joined = true;
  setStatus(true, "IN ROOM");
  ids.forEach(id => createPeer(id, true));
  refreshUI();
  toast("Berhasil masuk ke ruangan.");
});
socket.on("peer-joined", ({ id }) => {
  createPeer(id, false);
  toast("Perangkat baru bergabung.");
});
socket.on("peer-left", ({ id }) => {
  removePeer(id);
  toast("Satu perangkat telah keluar.");
});
socket.on("signal", handleSignal);
socket.on("app-error", toast);

async function startSharing() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    toast("Browser ini belum mendukung berbagi layar. Coba Chrome atau Edge terbaru melalui HTTPS.");
    return;
  }
  if (peers.size === 0) return toast("Belum ada perangkat penerima di ruangan.");

  try {
    // Audio sistem bersifat opsional dan bergantung pada browser/OS.
    try {
      localStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    } catch {
      localStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      toast("Layar dibagikan tanpa audio sistem.");
    }

    const videoTrack = localStream.getVideoTracks()[0] || null;
    const audioTrack = localStream.getAudioTracks()[0] || null;

    for (const peer of peers.values()) {
      await peer.videoSender.replaceTrack(videoTrack);
      await peer.audioSender.replaceTrack(audioTrack);
    }

    $("shareStatus").textContent = audioTrack ? "Layar + audio sedang dibagikan" : "Layar sedang dibagikan (tanpa audio)";
    shareBtn.disabled = true;
    stopShareBtn.disabled = false;
    if (videoTrack) videoTrack.onended = stopSharing;
    toast("Berbagi layar dimulai.");
  } catch (err) {
    localStream = null;
    if (err.name === "NotAllowedError") toast("Izin berbagi layar dibatalkan.");
    else toast("Tidak dapat membagikan layar: " + err.message);
    refreshUI();
  }
}

async function stopSharing() {
  if (!localStream) return;
  localStream.getTracks().forEach(track => track.stop());
  localStream = null;
  for (const peer of peers.values()) {
    await peer.videoSender.replaceTrack(null).catch(() => {});
    await peer.audioSender.replaceTrack(null).catch(() => {});
  }
  $("shareStatus").textContent = "Belum membagikan layar";
  refreshUI();
}

shareBtn.addEventListener("click", startSharing);
stopShareBtn.addEventListener("click", stopSharing);

$("fullscreenBtn").addEventListener("click", () => {
  const firstVideo = displayGrid.querySelector("video");
  if (!firstVideo) return;
  if (firstVideo.requestFullscreen) firstVideo.requestFullscreen();
  else toast("Fullscreen tidak didukung browser ini.");
});

refreshUI();