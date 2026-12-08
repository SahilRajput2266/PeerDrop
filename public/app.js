/**
 * PeerDrop - Client-side WebRTC DataChannel Engine
 * Direct browser-to-browser encrypted chunked file transmission.
 */

(function () {
  'use strict';

  // Network & Room Info with Persistence
  const urlParams = new URLSearchParams(window.location.search);
  let rawRoom = urlParams.get('room');
  if (!rawRoom) {
    // Check localStorage first so refresh never kicks user into a random new room
    rawRoom = localStorage.getItem('peerdrop_room');
    if (!rawRoom) {
      rawRoom = 'PD-' + Math.floor(1000 + Math.random() * 9000);
    }
    const newUrl = new URL(window.location.href);
    newUrl.searchParams.set('room', rawRoom);
    window.history.replaceState({}, '', newUrl.toString());
  }
  const roomId = rawRoom.trim().toUpperCase();
  localStorage.setItem('peerdrop_room', roomId);

  let serverNetworkIp = null;
  let serverPort = window.location.port || '3003';

  // UI Elements
  const relayChip = document.getElementById('relayChip');
  const relayDot = document.getElementById('relayDot');
  const relayText = document.getElementById('relayText');
  const roomCodeDisplay = document.getElementById('roomCodeDisplay');
  const roomPill = document.getElementById('roomPill');
  const btnCopyInvite = document.getElementById('btnCopyInvite');
  const localDeviceLabel = document.getElementById('localDeviceLabel');
  const devicePill = document.getElementById('devicePill');
  const formJoinRoom = document.getElementById('formJoinRoom');
  const inputCustomRoom = document.getElementById('inputCustomRoom');
  const btnJoinRoom = document.getElementById('btnJoinRoom');
  const btnNewRoom = document.getElementById('btnNewRoom');
  const lanInfoPill = document.getElementById('lanInfoPill');
  const lanUrlDisplay = document.getElementById('lanUrlDisplay');
  const btnCopyLanUrl = document.getElementById('btnCopyLanUrl');
  const scannerStatus = document.getElementById('scannerStatus');
  const peerPinsContainer = document.getElementById('peerPinsContainer');
  const dropzone = document.getElementById('dropzone');
  const fileInput = document.getElementById('fileInput');
  const transferHud = document.getElementById('transferHud');
  const hudFileName = document.getElementById('hudFileName');
  const hudFileSize = document.getElementById('hudFileSize');
  const hudSpeed = document.getElementById('hudSpeed');
  const hudPercent = document.getElementById('hudPercent');
  const hudProgressFill = document.getElementById('hudProgressFill');
  const hudStatus = document.getElementById('hudStatus');
  const historyList = document.getElementById('historyList');
  const historyCount = document.getElementById('historyCount');
  const btnHistoryClear = document.getElementById('btnHistoryClear');
  const toastContainer = document.getElementById('toastContainer');
  const btnHudDownload = document.getElementById('btnHudDownload');
  const btnHudDownloadText = document.getElementById('btnHudDownloadText');
  const hudFileIcon = document.getElementById('hudFileIcon');
  const portalTitle = document.getElementById('portalTitle');
  const portalSubtitle = document.getElementById('portalSubtitle');

  // Modal elements
  const modalBackdrop = document.getElementById('modalBackdrop');
  const inputDeviceName = document.getElementById('inputDeviceName');
  const btnCancelRename = document.getElementById('btnCancelRename');
  const btnSaveRename = document.getElementById('btnSaveRename');

  roomCodeDisplay.textContent = roomId;

  // Device Detection & Custom Name Persistence
  const ua = navigator.userAgent;
  let defaultDevice = 'Desktop Browser';
  if (/android/i.test(ua)) defaultDevice = 'Android Mobile';
  else if (/iPhone|iPad|iPod/i.test(ua)) defaultDevice = 'Apple iOS';
  else if (/Mac/i.test(ua)) defaultDevice = 'macOS Workstation';
  else if (/Windows/i.test(ua)) defaultDevice = 'Windows PC';

  let deviceName = localStorage.getItem('peerdrop_device_name') || defaultDevice;
  localDeviceLabel.textContent = deviceName;

  const centerRadarNode = document.getElementById('centerRadarNode');
  const centerNodeLabel = document.getElementById('centerNodeLabel');
  if (centerNodeLabel) centerNodeLabel.textContent = deviceName;

  // Device Rename Modal System
  function openRenameModal() {
    inputDeviceName.value = deviceName;
    modalBackdrop.style.display = 'flex';
    inputDeviceName.focus();
    inputDeviceName.select();
  }

  function saveNewDeviceName() {
    const val = (inputDeviceName.value || '').trim();
    if (val && val !== deviceName) {
      deviceName = val;
      localStorage.setItem('peerdrop_device_name', deviceName);
      localDeviceLabel.textContent = deviceName;
      if (centerNodeLabel) centerNodeLabel.textContent = deviceName;
      socket.emit('peer:update-name', { name: deviceName });
      showToast(`Device renamed to: ${deviceName} ✎`);
    }
    modalBackdrop.style.display = 'none';
  }

  if (devicePill) devicePill.addEventListener('click', openRenameModal);
  if (centerRadarNode) centerRadarNode.addEventListener('click', openRenameModal);
  if (btnCancelRename) btnCancelRename.addEventListener('click', () => { modalBackdrop.style.display = 'none'; });
  if (modalBackdrop) {
    modalBackdrop.addEventListener('click', (e) => {
      if (e.target === modalBackdrop) modalBackdrop.style.display = 'none';
    });
  }
  if (btnSaveRename) btnSaveRename.addEventListener('click', saveNewDeviceName);
  if (inputDeviceName) {
    inputDeviceName.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveNewDeviceName();
      }
    });
  }

  // Fetch Server Network Info (for LAN Wi-Fi sharing)
  fetch('/api/info')
    .then(r => r.json())
    .then(data => {
      serverNetworkIp = data.networkIp;
      serverPort = data.port;
      if (serverNetworkIp && serverNetworkIp !== 'localhost' && serverNetworkIp !== '127.0.0.1') {
        const lanUrl = `http://${serverNetworkIp}:${serverPort}`;
        lanUrlDisplay.textContent = lanUrl;
        lanInfoPill.style.display = 'flex';
      }
    })
    .catch(() => {});

  // Socket Connection URL:
  // Central WebRTC Socket.io Signaling Server (Thakur Boot House on Render)
  const THAKUR_BACKEND_URL = 'https://thakurboothouse.onrender.com';

  // Always connect to Thakur Boot House backend so every device (PC, Mobile, Vercel)
  // joins the exact same signaling room regardless of where frontend is loaded from.
  const backendParam = urlParams.get('backend');
  let socketUrl = (backendParam === 'local') ? '' : THAKUR_BACKEND_URL;

  if (typeof io === 'undefined') {
    if (relayText) relayText.textContent = 'OFFLINE';
    if (scannerStatus) {
      scannerStatus.textContent = 'Could not load the connection library. Check your internet and reload the page.';
      scannerStatus.style.color = '#EF4444';
    }
    showToast('❌ Network library failed to load. Please reload.');
    return;
  }

  // Polling-first handshake with auto WebSocket promotion (guaranteed mobile carrier & Wi-Fi compatibility)
  let socket = io(socketUrl, {
    transports: ['polling', 'websocket'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelayMax: 5000,
    reconnectionDelay: 1000,
    timeout: 12000,
  });

  // Client-side keep-alive heartbeat to Thakur Boot House backend (every 4 mins)
  function sendBackendHeartbeat() {
    fetch(`${THAKUR_BACKEND_URL}/api/v1/health`, { mode: 'no-cors' }).catch(() => {});
  }
  setInterval(sendBackendHeartbeat, 4 * 60 * 1000);

  // WebRTC Configuration (Multi-STUN with ICE pre-gathering pool)
  const rtcConfig = {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' },
      { urls: 'stun:stun3.l.google.com:19302' },
      { urls: 'stun:stun4.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' },
      { urls: 'stun:global.stun.twilio.com:3478' }
    ],
    iceCandidatePoolSize: 10
  };

  const peers = new Map(); // targetId -> { pc, dc, name, device, pendingCandidates: [] }
  const earlyCandidates = new Map(); // senderId -> candidate[] (catches candidates arriving before offer)

  // Join Signaling Room
  function teardownPeer(peerId) {
    const p = peers.get(peerId);
    if (p) {
      try { p.dc && p.dc.close(); } catch (e) {}
      try { p.pc && p.pc.close(); } catch (e) {}
      peers.delete(peerId);
    }
    earlyCandidates.delete(peerId);
    receiveStates.delete(peerId);
  }

  socket.on('connect', () => {
    // A reconnect gives us a new socket.id; other peers drop our old id, so drop theirs too
    for (const id of Array.from(peers.keys())) teardownPeer(id);
    earlyCandidates.clear();
    peerPinsContainer.innerHTML = '';
    socket.emit('room:join', {
      roomId,
      clientName: deviceName + ' #' + socket.id.substring(0, 4),
      device: deviceName
    });
    if (relayDot) relayDot.className = 'relay-dot connected';
    if (relayText) relayText.textContent = 'LIVE';
    showToast(`Connected to room: ${roomId} (LIVE) ✨`);
    updateScannerState();
  });

  let failoverAttempts = 0;
  socket.on('connect_error', (err) => {
    console.warn('Socket connection attempt notice:', err.message);
    if (relayDot) relayDot.className = 'relay-dot connecting';
    if (relayText) relayText.textContent = 'CONNECTING';
    if (scannerStatus) {
      scannerStatus.textContent = `Connecting to mesh signaling... (${err.message || 'Retrying'})`;
      scannerStatus.style.color = '#F59E0B';
    }

    // Auto-failover: If cloud signaling is blocked or timing out on mobile Wi-Fi,
    // seamlessly switch to local Node relay on the host machine
    failoverAttempts++;
    if (failoverAttempts >= 2 && socketUrl && (window.location.port === '3003' || window.location.port === '5050')) {
      console.warn('Switching to local network relay server...');
      socketUrl = '';
      failoverAttempts = 0;
      try {
        socket.disconnect();
        socket.io.uri = window.location.origin;
        socket.connect();
      } catch (_) {}
    }
  });

  socket.on('disconnect', (reason) => {
    console.warn('Socket disconnected:', reason);
    if (relayDot) relayDot.className = 'relay-dot disconnected';
    if (relayText) relayText.textContent = 'OFFLINE';
    if (scannerStatus) {
      scannerStatus.textContent = 'Disconnected from signaling relay. Reconnecting...';
      scannerStatus.style.color = '#F59E0B';
    }
  });

  // Received list of existing peers in room
  socket.on('room:peers', (existingPeers) => {
    existingPeers.forEach(peer => {
      addPeerPin(peer);
      initiatePeerConnection(peer.id, true, peer.name);
    });
    updateScannerState();
  });

  // A new peer entered the room
  socket.on('peer:joined', (peer) => {
    addPeerPin(peer);
    initiatePeerConnection(peer.id, false, peer.name);
    showToast(`${splitPeerName(peer.name)[0]} joined the room`);
    updateScannerState();
  });

  // Real-time peer name update broadcast
  socket.on('peer:updated', (updatedPeer) => {
    if (peers.has(updatedPeer.id)) {
      const p = peers.get(updatedPeer.id);
      p.name = updatedPeer.name;
    }
    const pin = document.getElementById('pin-' + updatedPeer.id);
    if (pin) renderPeerLabel(pin, updatedPeer);
    showToast(`Peer renamed to ${splitPeerName(updatedPeer.name)[0]} ✎`);
  });

  // Peer disconnected
  socket.on('peer:left', (peerId) => {
    removePeerPin(peerId);
    teardownPeer(peerId);
    showToast('A peer disconnected');
    updateScannerState();
  });

  // WebRTC Signaling Handlers
  socket.on('signal:offer', async ({ senderId, senderInfo, offer }) => {
   try {
    let peer = peers.get(senderId);
    if (!peer) {
      peer = initiatePeerConnection(senderId, false, senderInfo?.name);
    }
    await peer.pc.setRemoteDescription(new RTCSessionDescription(offer));

    // Process queued early candidates and pending candidates
    const allPending = [
      ...(earlyCandidates.get(senderId) || []),
      ...(peer.pendingCandidates || [])
    ];
    peer.pendingCandidates = [];
    earlyCandidates.delete(senderId);

    for (const cand of allPending) {
      try {
        await peer.pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch (err) {
        console.warn('ICE add error:', err);
      }
    }

    const answer = await peer.pc.createAnswer();
    await peer.pc.setLocalDescription(answer);
    socket.emit('signal:answer', { targetId: senderId, answer });
   } catch (err) {
    console.error('Failed to handle offer:', err);
   }
  });

  socket.on('signal:answer', async ({ senderId, answer }) => {
    const peer = peers.get(senderId);
    if (peer) {
      try {
        await peer.pc.setRemoteDescription(new RTCSessionDescription(answer));
      } catch (err) {
        console.error('Failed to apply answer:', err);
        return;
      }

      // Process queued candidates
      const allPending = [
        ...(earlyCandidates.get(senderId) || []),
        ...(peer.pendingCandidates || [])
      ];
      peer.pendingCandidates = [];
      earlyCandidates.delete(senderId);

      for (const cand of allPending) {
        try {
          await peer.pc.addIceCandidate(new RTCIceCandidate(cand));
        } catch (err) {
          console.warn('ICE add error:', err);
        }
      }
    }
  });

  socket.on('signal:candidate', async ({ senderId, candidate }) => {
    if (!candidate) return;
    const peer = peers.get(senderId);
    if (peer) {
      if (peer.pc.remoteDescription && peer.pc.remoteDescription.type) {
        try {
          await peer.pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (err) {
          console.warn('ICE Candidate error', err);
        }
      } else {
        peer.pendingCandidates.push(candidate);
      }
    } else {
      // Store in earlyCandidates queue until offer is received
      if (!earlyCandidates.has(senderId)) {
        earlyCandidates.set(senderId, []);
      }
      earlyCandidates.get(senderId).push(candidate);
    }
  });

  // Peer Connection Lifecycle
  function initiatePeerConnection(targetId, isInitiator, peerName) {
    if (peers.has(targetId)) teardownPeer(targetId);
    const pc = new RTCPeerConnection(rtcConfig);
    const peerData = { 
      pc, 
      dc: null, 
      name: peerName || 'Peer',
      pendingCandidates: []
    };
    peers.set(targetId, peerData);

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        socket.emit('signal:candidate', { targetId, candidate: e.candidate });
      }
    };

    // Auto-recover on ICE glitches
    pc.oniceconnectionstatechange = () => {
      console.log(`ICE Connection state [${targetId}]:`, pc.iceConnectionState);
      if (pc.iceConnectionState === 'failed') {
        setPeerStatus(targetId, 'relay');
        console.warn('ICE connection failed. Triggering ICE restart...');
        if (isInitiator && pc.restartIce) {
          try {
            pc.restartIce();
            pc.createOffer({ iceRestart: true })
              .then(offer => pc.setLocalDescription(offer))
              .then(() => socket.emit('signal:offer', { targetId, offer: pc.localDescription }))
              .catch(err => console.warn('ICE restart failed:', err));
          } catch (_) {}
        }
      }
      updateScannerState();
    };

    if (isInitiator) {
      const dc = pc.createDataChannel('fileTransfer');
      setupDataChannel(dc, targetId);
      peerData.dc = dc;

      pc.createOffer()
        .then(offer => pc.setLocalDescription(offer))
        .then(() => socket.emit('signal:offer', { targetId, offer: pc.localDescription }))
        .catch(err => console.error('Failed to create offer:', err));
    } else {
      pc.ondatachannel = (e) => {
        const dc = e.channel;
        setupDataChannel(dc, targetId);
        peerData.dc = dc;
      };
    }

    return peerData;
  }

  // In-Memory Session Cache for Received Files (enables later downloading without re-transfer)
  const sessionReceivedBlobs = new Map(); // fileId -> { fileId, blob, name, size, mimeType, objectUrl }

  function triggerFileDownload(url, filename) {
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || 'download';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch (e) {
      console.warn('Auto-download notice (manual button available):', e);
    }
  }

  // Incoming file receive state, kept per sending peer
  const receiveStates = new Map(); // peerId -> { meta, buffers, bytes, startTime, lastUi }
  let transferStartTime = 0;

  // Keep the phone screen awake while a transfer runs (a locked screen suspends the tab and kills it)
  let wakeLock = null;
  let wakeLockUsers = 0;
  async function acquireWakeLock() {
    wakeLockUsers++;
    try {
      if (!wakeLock && 'wakeLock' in navigator && document.visibilityState === 'visible') {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      }
    } catch (_) {}
  }
  function releaseWakeLock() {
    wakeLockUsers = Math.max(0, wakeLockUsers - 1);
    if (wakeLockUsers === 0 && wakeLock) {
      wakeLock.release().catch(() => {});
      wakeLock = null;
    }
  }
  document.addEventListener('visibilitychange', () => {
    // The browser drops the lock when the tab is hidden; take it back when the user returns
    if (document.visibilityState === 'visible' && wakeLockUsers > 0 && !wakeLock) {
      wakeLockUsers--;
      acquireWakeLock();
    }
  });

  function setupDataChannel(dc, peerId) {
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = 256 * 1024;

    dc.onopen = () => {
      showToast(`Direct P2P link open with ${splitPeerName(peers.get(peerId)?.name || 'peer')[0]} ⚡`);
      setPeerStatus(peerId, 'p2p');
      updateScannerState();
    };

    dc.onclose = () => {
      if (peers.has(peerId)) setPeerStatus(peerId, 'connecting');
      updateScannerState();
    };

    dc.onerror = (err) => {
      console.error('DataChannel error:', err);
    };

    dc.onmessage = (e) => handleIncomingData(peerId, e.data);
  }

  // Relay fallback: chunks forwarded through the signaling server when no direct P2P path exists
  socket.on('relay:data', (msg, ack) => {
    if (msg && msg.senderId) {
      const p = peers.get(msg.senderId);
      if (!(p && p.dc && p.dc.readyState === 'open')) setPeerStatus(msg.senderId, 'relay');
      handleIncomingData(msg.senderId, msg.data);
    }
    if (typeof ack === 'function') ack();
  });

  function toArrayBuffer(data) {
    if (data instanceof ArrayBuffer) return data;
    if (ArrayBuffer.isView(data)) return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    return null;
  }

  // Shared receive path for both transports (direct DataChannel and server relay)
  function handleIncomingData(peerId, data) {
    try {
      if (typeof data === 'string') {
        const msg = JSON.parse(data);
        if (msg.type === 'file-start') {
          if (!receiveStates.has(peerId)) acquireWakeLock();
          receiveStates.set(peerId, { meta: msg, buffers: [], bytes: 0, startTime: Date.now(), lastUi: 0 });
          transferHud.style.display = 'block';
          if (btnHudDownload) btnHudDownload.style.display = 'none';
          hudFileName.textContent = msg.name;
          if (hudFileIcon) hudFileIcon.textContent = fileEmoji(msg.name, msg.mimeType);
          hudFileSize.textContent = `0 B / ${formatBytes(msg.size)}`;
          hudPercent.textContent = '0%';
          hudProgressFill.style.width = '0%';
          hudSpeed.textContent = '0 MB/s';
          hudStatus.textContent = msg.via === 'relay'
            ? 'Receiving via secure relay (direct P2P unavailable)...'
            : 'Receiving encrypted stream...';
        } else if (msg.type === 'file-end') {
          const st = receiveStates.get(peerId);
          if (!st) return;
          receiveStates.delete(peerId);
          releaseWakeLock();

          const fileId = 'rec_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5);
          const fileName = st.meta.name;
          const fileSize = st.meta.size;
          const mimeType = st.meta.mimeType || 'application/octet-stream';

          const blob = new Blob(st.buffers, { type: mimeType });
          st.buffers = []; // Release chunk references

          if (blob.size !== fileSize) {
            hudStatus.textContent = `Transfer incomplete (${formatBytes(blob.size)} of ${formatBytes(fileSize)}). Please resend.`;
            showToast(`❌ ${fileName} arrived incomplete. Ask the sender to resend.`);
            return;
          }

          const downloadUrl = URL.createObjectURL(blob);
          sessionReceivedBlobs.set(fileId, { fileId, blob, name: fileName, size: fileSize, mimeType, objectUrl: downloadUrl });

          // Try auto-download once (mobile browsers may block it; the button below always works)
          triggerFileDownload(downloadUrl, fileName);

          if (btnHudDownload) {
            btnHudDownload.style.display = 'inline-flex';
            if (btnHudDownloadText) btnHudDownloadText.textContent = `Download (${formatBytes(fileSize)})`;
            btnHudDownload.onclick = () => {
              triggerFileDownload(downloadUrl, fileName);
              showToast(`Saving ${fileName} 💾`);
            };
          }

          hudStatus.textContent = 'Transfer complete! Ready to save.';
          hudPercent.textContent = '100%';
          hudProgressFill.style.width = '100%';
          addHistoryItem(fileName, formatBytes(fileSize), 'Received', fileId);
          showToast(`Received ${fileName} 🎉`);
        }
        return;
      }

      // Binary chunk
      const st = receiveStates.get(peerId);
      const buf = toArrayBuffer(data);
      if (!st || !buf) return;

      st.buffers.push(buf);
      st.bytes += buf.byteLength;

      const now = Date.now();
      if (now - st.lastUi > 80 || st.bytes >= st.meta.size) {
        st.lastUi = now;
        const pct = st.meta.size ? Math.min(100, Math.floor((st.bytes / st.meta.size) * 100)) : 100;
        hudPercent.textContent = pct + '%';
        hudProgressFill.style.width = pct + '%';
        hudFileSize.textContent = `${formatBytes(st.bytes)} / ${formatBytes(st.meta.size)}`;
        const elapsedSec = (now - st.startTime) / 1000;
        hudSpeed.textContent = ((st.bytes / (1024 * 1024)) / (elapsedSec || 1)).toFixed(1) + ' MB/s';
      }
    } catch (err) {
      console.error('Error handling incoming data:', err);
    }
  }

  // Robust File Sending Engine with Slice Chunking & Backpressure Control
  const CHUNK_SIZE = 64 * 1024; // 64 KB binary chunk size (WebRTC standard limit)
  const BUFFER_THRESHOLD = 512 * 1024; // 512 KB backpressure threshold
  const RELAY_WINDOW = 8; // relay chunks in flight before waiting for the receiver's ack
  const P2P_WAIT_MS = 8000; // how long to wait for a direct tunnel before using the relay
  let isTransferring = false;

  async function waitDrain(dc) {
    while (dc.readyState === 'open' && dc.bufferedAmount > BUFFER_THRESHOLD) {
      await waitDrainOnce(dc);
    }
  }

  function waitDrainOnce(dc) {
    return new Promise(resolve => {
      let resolved = false;
      function done() {
        if (resolved) return;
        resolved = true;
        dc.removeEventListener('bufferedamountlow', done);
        clearTimeout(timer);
        resolve();
      }
      const timer = setTimeout(done, 50);
      dc.addEventListener('bufferedamountlow', done);
    });
  }

  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

  async function waitUntil(cond, timeoutMs) {
    const end = Date.now() + timeoutMs;
    while (!cond() && Date.now() < end) await sleep(100);
    return cond();
  }

  function isP2PFailed(p) {
    return p.pc && (p.pc.connectionState === 'failed' || p.pc.iceConnectionState === 'failed' || p.pc.connectionState === 'closed');
  }

  // Direct DataChannel target
  function createP2PTarget(peerId, dc) {
    return {
      peerId, mode: 'p2p',
      isOpen: () => dc.readyState === 'open',
      async send(data) {
        await waitDrain(dc);
        if (dc.readyState !== 'open') throw new Error('P2P channel closed');
        dc.send(data);
      },
      async flush() {
        while (dc.readyState === 'open' && dc.bufferedAmount > 0) await sleep(20);
      }
    };
  }

  // Server relay target with a sliding window of acknowledged chunks (end-to-end backpressure)
  function createRelayTarget(peerId) {
    let inflight = 0;
    let failed = null;
    let waiters = [];
    const notify = () => { const w = waiters; waiters = []; w.forEach(f => f()); };
    const waitFor = (cond) => new Promise(res => {
      const check = () => (cond() ? res() : waiters.push(check));
      check();
    });
    return {
      peerId, mode: 'relay',
      isOpen: () => !failed,
      async send(data) {
        await waitFor(() => failed || inflight < RELAY_WINDOW);
        if (failed) throw failed;
        inflight++;
        socket.timeout(30000).emit('relay:data', { targetId: peerId, data }, (err, res) => {
          inflight--;
          if (err || !res || !res.ok) {
            failed = failed || new Error(err ? 'Relay timed out' : ((res && res.error) || 'Relay unavailable'));
          }
          notify();
        });
      },
      async flush() {
        await waitFor(() => failed || inflight === 0);
        if (failed) throw failed;
      }
    };
  }

  // Pick a transport for every peer: direct P2P when it opens, otherwise the relay
  async function collectTargets() {
    if (!socket.connected) {
      // Common on mobile: opening the file picker backgrounds the tab and drops the socket
      hudStatus.textContent = 'Reconnecting to signaling server...';
      await waitUntil(() => socket.connected, 20000);
      if (!socket.connected) throw new Error('No connection to the signaling server. Check your internet.');
    }

    // After a reconnect the peer list is rebuilt; give it a moment to arrive
    await waitUntil(() => peers.size > 0, 5000);
    if (peers.size === 0) return [];

    const settled = () => Array.from(peers.values()).every(p => (p.dc && p.dc.readyState === 'open') || isP2PFailed(p) || p.p2pTimedOut);
    if (!settled()) {
      hudStatus.textContent = 'Connecting direct P2P tunnel...';
      await waitUntil(settled, P2P_WAIT_MS);
    }
    // Remember peers that never got a direct tunnel so the next file goes straight to the relay
    for (const p of peers.values()) {
      if (!(p.dc && p.dc.readyState === 'open')) p.p2pTimedOut = true;
    }

    return Array.from(peers.entries()).map(([peerId, p]) => {
      if (p.dc && p.dc.readyState === 'open') return createP2PTarget(peerId, p.dc);
      setPeerStatus(peerId, 'relay');
      return createRelayTarget(peerId);
    });
  }

  async function sendFileToPeers(file) {
    if (isTransferring) {
      showToast('⚠️ Transfer already in progress. Please wait.');
      return;
    }

    isTransferring = true;
    acquireWakeLock();
    transferHud.style.display = 'block';
    if (btnHudDownload) btnHudDownload.style.display = 'none';
    hudFileName.textContent = file.name;
    if (hudFileIcon) hudFileIcon.textContent = fileEmoji(file.name, file.type);
    hudFileSize.textContent = `0 B / ${formatBytes(file.size)}`;
    hudPercent.textContent = '0%';
    hudProgressFill.style.width = '0%';
    hudSpeed.textContent = '0 MB/s';
    hudStatus.textContent = 'Preparing transfer...';
    let lastUiUpdate = 0;

    try {
      let targets = await collectTargets();
      if (targets.length === 0) {
        hudStatus.textContent = 'No other devices in this room yet.';
        showToast('⚠️ No other devices in this room yet. Share the invite link to connect!');
        return;
      }

      const viaRelay = targets.some(t => t.mode === 'relay');
      if (viaRelay) console.warn('Direct P2P unavailable for some peers; using relay fallback.');

      // Send to every target; drop a target that fails instead of aborting the others
      async function sendAll(data) {
        await Promise.all(targets.map(t => t.send(data).catch(err => {
          console.warn(`Send to ${t.peerId} failed:`, err);
          t.dead = err;
        })));
        targets = targets.filter(t => !t.dead);
        if (targets.length === 0) throw new Error('Connection to the other device was lost');
      }

      // 1. Metadata
      await Promise.all(targets.map(t => t.send(JSON.stringify({
        type: 'file-start',
        name: file.name,
        size: file.size,
        mimeType: file.type || 'application/octet-stream',
        via: t.mode
      })).catch(err => { t.dead = err; })));
      targets = targets.filter(t => !t.dead);
      if (targets.length === 0) throw new Error('Could not reach the other device');

      hudStatus.textContent = viaRelay
        ? 'Streaming via secure relay (direct P2P unavailable on this network)...'
        : 'Streaming file chunks directly to peer(s)...';
      transferStartTime = Date.now();

      // 2. Binary chunks
      let sentBytes = 0;
      for (let offset = 0; offset < file.size; offset += CHUNK_SIZE) {
        const chunk = await file.slice(offset, Math.min(offset + CHUNK_SIZE, file.size)).arrayBuffer();
        await sendAll(chunk);
        sentBytes += chunk.byteLength;

        const now = Date.now();
        if (now - lastUiUpdate > 80 || sentBytes >= file.size) {
          lastUiUpdate = now;
          const pct = Math.min(100, Math.floor((sentBytes / file.size) * 100));
          hudPercent.textContent = pct + '%';
          hudProgressFill.style.width = pct + '%';
          hudFileSize.textContent = `${formatBytes(sentBytes)} / ${formatBytes(file.size)}`;
          const elapsedSec = (now - transferStartTime) / 1000;
          hudSpeed.textContent = ((sentBytes / (1024 * 1024)) / (elapsedSec || 1)).toFixed(1) + ' MB/s';
        }
      }

      // 3. End marker, then wait until everything has actually left / been acknowledged
      await sendAll(JSON.stringify({ type: 'file-end' }));
      await Promise.all(targets.map(t => t.flush()));

      hudStatus.textContent = 'Transfer Completed Successfully! 🚀';
      hudPercent.textContent = '100%';
      hudProgressFill.style.width = '100%';
      addHistoryItem(file.name, formatBytes(file.size), 'Sent');
      showToast(`Successfully sent ${file.name} 🚀`);
      setTimeout(() => {
        if (!isTransferring) transferHud.style.display = 'none';
      }, 4000);

    } catch (err) {
      console.error('File transfer error:', err);
      hudStatus.textContent = 'Transfer Interrupted: ' + (err.message || 'Unknown error');
      showToast('❌ Transfer failed: ' + (err.message || 'Error occurred'));
    } finally {
      isTransferring = false;
      releaseWakeLock();
    }
  }

  // Radar UI Nodes
  // Server names peers "Device Name #ab12"; show the name and keep the short id as a quiet suffix
  function splitPeerName(name) {
    const m = /^(.*?)\s+(#[\w-]{2,8})$/.exec(name || '');
    return m ? [m[1], m[2]] : [name || 'Peer', ''];
  }

  const STATUS_LABELS = { connecting: 'Connecting', p2p: 'Direct P2P', relay: 'Relay' };

  function setPeerStatus(peerId, status) {
    const pin = document.getElementById('pin-' + peerId);
    if (!pin) return;
    pin.dataset.status = status;
    const tag = pin.querySelector('.peer-pin-status');
    if (tag) tag.textContent = STATUS_LABELS[status] || status;
  }

  // Spread peers evenly around the radar so they never overlap each other or your own node
  function layoutPeerPins() {
    const pins = Array.from(peerPinsContainer.querySelectorAll('.peer-pin'));
    const n = pins.length;
    const radius = n > 4 ? 38 : 34;
    pins.forEach((pin, i) => {
      const angle = (-120 + (360 / Math.max(n, 1)) * i) * Math.PI / 180;
      pin.style.left = (50 + radius * Math.cos(angle)) + '%';
      pin.style.top = (50 + radius * Math.sin(angle)) + '%';
    });
  }

  function renderPeerLabel(pin, peer) {
    const [main, suffix] = splitPeerName(peer.name);
    const nameEl = pin.querySelector('.peer-pin-name');
    nameEl.innerHTML = `${escapeHTML(main)}${suffix ? ` <span class="peer-pin-suffix">${escapeHTML(suffix)}</span>` : ''}`;
    pin.querySelector('.peer-pin-avatar').setAttribute('title', `${peer.name} (${peer.device || 'Peer'})`);
  }

  function addPeerPin(peer) {
    if (document.getElementById('pin-' + peer.id)) return;
    const pin = document.createElement('div');
    pin.id = 'pin-' + peer.id;
    pin.className = 'peer-pin';
    pin.dataset.status = 'connecting';

    const isMobile = /mobile|iphone|android|ipad|ios/i.test(peer.device || '');
    const deviceIconSvg = isMobile
      ? `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="5" y="2" width="14" height="20" rx="3" ry="3"></rect><line x1="12" y1="18" x2="12.01" y2="18"></line></svg>`
      : `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect><line x1="8" y1="21" x2="16" y2="21"></line><line x1="12" y1="17" x2="12" y2="21"></line></svg>`;

    pin.innerHTML = `
      <div class="peer-pin-avatar">${deviceIconSvg}</div>
      <span class="peer-pin-name"></span>
      <span class="peer-pin-status">${STATUS_LABELS.connecting}</span>
    `;
    renderPeerLabel(pin, peer);

    pin.addEventListener('click', (e) => {
      e.stopPropagation();
      fileInput.click();
    });

    peerPinsContainer.appendChild(pin);
    layoutPeerPins();
  }

  function removePeerPin(peerId) {
    const pin = document.getElementById('pin-' + peerId);
    if (pin) pin.remove();
    layoutPeerPins();
  }

  // Active navigation tab synchronization
  const allTabs = document.querySelectorAll('.nav-tab, .m-tab');
  allTabs.forEach(tab => {
    tab.addEventListener('click', () => {
      const href = tab.getAttribute('href');
      allTabs.forEach(t => {
        if (t.getAttribute('href') === href) {
          t.classList.add('active');
        } else {
          t.classList.remove('active');
        }
      });
    });
  });

  function updateScannerState() {
    const ready = Array.from(peers.values()).filter(p => p.dc && p.dc.readyState === 'open').length;
    const plural = (n) => `${n} device${n === 1 ? '' : 's'}`;
    let state;
    if (ready > 0) {
      state = 'ready';
      scannerStatus.textContent = `${plural(ready)} connected · ready`;
      scannerStatus.style.color = '#10B981';
    } else if (peers.size > 0) {
      state = 'connecting';
      scannerStatus.textContent = `${plural(peers.size)} found · linking...`;
      scannerStatus.style.color = '#F59E0B';
    } else {
      state = 'waiting';
      scannerStatus.textContent = 'Scanning for devices...';
      scannerStatus.style.color = '#94A3B8';
    }
    if (dropzone) dropzone.dataset.state = state;
    if (portalTitle && portalSubtitle) {
      if (state === 'ready') {
        portalTitle.textContent = `Send to ${plural(Math.max(ready, peers.size))}`;
        portalSubtitle.textContent = 'Drop files here, or tap to choose. They go straight to the other device.';
      } else if (state === 'connecting') {
        portalTitle.textContent = 'Linking devices...';
        portalSubtitle.textContent = "You can pick files now. They'll send as soon as the link is up.";
      } else {
        portalTitle.textContent = 'Waiting for another device';
        portalSubtitle.textContent = 'Open this room on your other device. Tap Share to scan a QR code.';
      }
    }
  }

  // Drag & Drop / File Selection Setup (sequential handling of multiple files)
  fileInput.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files);
    e.target.value = '';
    for (const file of files) {
      await sendFileToPeers(file);
    }
  });

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });

  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));

  dropzone.addEventListener('drop', async (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    const files = Array.from(e.dataTransfer.files);
    for (const file of files) {
      await sendFileToPeers(file);
    }
  });

  // Robust Copy Helper (works on HTTP and HTTPS)
  function copyText(text, successMsg) {
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(() => {
        showToast(successMsg);
      }).catch(() => {
        fallbackCopy(text, successMsg);
      });
    } else {
      fallbackCopy(text, successMsg);
    }
  }

  function fallbackCopy(text, successMsg) {
    try {
      const textArea = document.createElement('textarea');
      textArea.value = text;
      textArea.style.position = 'fixed';
      textArea.style.left = '-9999px';
      textArea.style.top = '0';
      document.body.appendChild(textArea);
      textArea.focus();
      textArea.select();
      const successful = document.execCommand('copy');
      document.body.removeChild(textArea);
      if (successful) {
        showToast(successMsg);
      } else {
        prompt('Copy room details:', text);
      }
    } catch (err) {
      prompt('Copy room details:', text);
    }
  }

  // Copy Room Code when clicking on Room badge
  roomPill.addEventListener('click', () => {
    copyText(roomId, `Room Code "${roomId}" copied 📋`);
  });

  // Join Room by typing custom ID (supports room code, 4-digit pin, or pasted invite URL)
  function joinCustomRoom() {
    let entered = (inputCustomRoom.value || '').trim();
    if (!entered) {
      showToast('⚠️ Please enter a room ID');
      inputCustomRoom.focus();
      return;
    }

    // Handle pasted full URLs (e.g. https://peerdrop.vercel.app/?room=PD-1234 or LAN links)
    try {
      if (entered.includes('?room=') || entered.startsWith('http://') || entered.startsWith('https://')) {
        const parsed = new URL(entered, window.location.origin);
        const r = parsed.searchParams.get('room');
        if (r) entered = r;
      }
    } catch (_) {}

    entered = entered.trim().toUpperCase();

    // Auto-prefix 4 numeric digits like "1234" to "PD-1234"
    if (/^\d{4}$/.test(entered)) {
      entered = 'PD-' + entered;
    }

    if (entered === roomId) {
      showToast(`ℹ️ Already in room: ${roomId}`);
      return;
    }
    localStorage.setItem('peerdrop_room', entered);
    const targetUrl = new URL(window.location.href);
    targetUrl.searchParams.set('room', entered);
    window.location.href = targetUrl.toString();
  }

  formJoinRoom.addEventListener('submit', (e) => {
    e.preventDefault();
    joinCustomRoom();
  });

  btnJoinRoom.addEventListener('click', (e) => {
    e.preventDefault();
    joinCustomRoom();
  });

  // Create New Random Room
  btnNewRoom.addEventListener('click', () => {
    const newRoom = 'PD-' + Math.floor(1000 + Math.random() * 9000);
    localStorage.setItem('peerdrop_room', newRoom);
    const targetUrl = new URL(window.location.href);
    targetUrl.searchParams.set('room', newRoom);
    window.location.href = targetUrl.toString();
  });

  // Invite / Share sheet with QR code
  function getInviteUrl() {
    let host = window.location.host;
    const isLocalhost = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    if (isLocalhost && serverNetworkIp && serverNetworkIp !== 'localhost') {
      host = `${serverNetworkIp}:${serverPort}`;
    }
    const url = new URL(`${window.location.protocol}//${host}${window.location.pathname}`);
    url.searchParams.set('room', roomId);
    const backend = urlParams.get('backend');
    if (backend) url.searchParams.set('backend', backend);
    return url.toString();
  }

  const shareBackdrop = document.getElementById('shareBackdrop');
  const shareQr = document.getElementById('shareQr');
  const shareLinkText = document.getElementById('shareLinkText');
  const shareRoomCode = document.getElementById('shareRoomCode');
  const btnShareNative = document.getElementById('btnShareNative');
  const btnShareCopy = document.getElementById('btnShareCopy');
  const btnShareClose = document.getElementById('btnShareClose');
  let qrLibPromise = null;

  function loadQrLib() {
    if (window.qrcode) return Promise.resolve(window.qrcode);
    if (!qrLibPromise) {
      qrLibPromise = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js';
        s.onload = () => (window.qrcode ? resolve(window.qrcode) : reject(new Error('QR unavailable')));
        s.onerror = () => { qrLibPromise = null; reject(new Error('QR unavailable')); };
        document.head.appendChild(s);
      });
    }
    return qrLibPromise;
  }

  function closeShareModal() { shareBackdrop.style.display = 'none'; }

  function openShareModal() {
    const url = getInviteUrl();
    shareLinkText.textContent = url;
    shareRoomCode.textContent = roomId;
    btnShareNative.style.display = navigator.share ? '' : 'none';
    shareBackdrop.style.display = 'flex';
    shareQr.innerHTML = '<div class="share-qr-loading">Generating QR…</div>';
    loadQrLib().then(qrcode => {
      const qr = qrcode(0, 'M');
      qr.addData(url);
      qr.make();
      shareQr.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
    }).catch(() => {
      shareQr.innerHTML = '<div class="share-qr-loading">QR code unavailable offline. Use the link below.</div>';
    });
  }

  btnCopyInvite.addEventListener('click', openShareModal);
  btnShareClose.addEventListener('click', closeShareModal);
  shareBackdrop.addEventListener('click', (e) => { if (e.target === shareBackdrop) closeShareModal(); });
  btnShareCopy.addEventListener('click', () => copyText(getInviteUrl(), 'Invite link copied 📋'));
  shareLinkText.addEventListener('click', () => copyText(getInviteUrl(), 'Invite link copied 📋'));
  btnShareNative.addEventListener('click', () => {
    navigator.share({ title: 'PeerDrop', text: `Join my PeerDrop room ${roomId}`, url: getInviteUrl() }).catch(() => {});
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    closeShareModal();
    modalBackdrop.style.display = 'none';
  });

  // Copy LAN URL
  if (btnCopyLanUrl) {
    btnCopyLanUrl.addEventListener('click', () => {
      const lanUrl = lanUrlDisplay.textContent;
      copyText(lanUrl, 'Wi-Fi URL copied: ' + lanUrl + ' 📋');
    });
  }
  if (lanUrlDisplay) {
    lanUrlDisplay.addEventListener('click', () => {
      const lanUrl = lanUrlDisplay.textContent;
      copyText(lanUrl, 'Wi-Fi URL copied: ' + lanUrl + ' 📋');
    });
  }

  // ==========================================================
  // Persistent History Engine (Survives Refresh!)
  // ==========================================================
  const STORAGE_KEY = 'peerdrop_transfers_history';

  function getSavedHistory() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY)) || [];
    } catch (e) {
      return [];
    }
  }

  function saveHistoryToStorage(item) {
    const history = getSavedHistory();
    history.unshift(item);
    // Keep last 40 items
    if (history.length > 40) history.pop();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(history));
  }

  function renderHistoryDOM(item) {
    const emptyEl = document.getElementById('historyEmpty');
    if (emptyEl) emptyEl.remove();

    const div = document.createElement('div');
    div.className = 'history-item';
    const timeStr = item.time ? new Date(item.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Just now';
    const canDownload = item.fileId && sessionReceivedBlobs.has(item.fileId);

    div.innerHTML = `
      <span class="history-item-icon">${fileEmoji(item.name)}</span>
      <div class="history-item-left">
        <span class="history-item-name" title="${escapeHTML(item.name)}">${escapeHTML(item.name)}</span>
        <span class="history-item-meta">${escapeHTML(item.size)} &bull; ${timeStr}</span>
      </div>
      <div class="history-item-actions">
        ${canDownload ? `<button type="button" class="btn-history-download" data-file-id="${item.fileId}" title="Download this file again"><span>⬇ Download</span></button>` : ''}
        <span class="history-badge-type ${item.type === 'Sent' ? 'type-sent' : 'type-received'}">${item.type}</span>
      </div>
    `;

    if (canDownload) {
      const btn = div.querySelector('.btn-history-download');
      if (btn) {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const cached = sessionReceivedBlobs.get(item.fileId);
          if (cached && cached.objectUrl) {
            triggerFileDownload(cached.objectUrl, cached.name);
            showToast(`Downloading ${cached.name} 💾`);
          } else {
            showToast('⚠️ File expired from memory. Please request a new transfer.');
          }
        });
      }
    }

    historyList.prepend(div);
  }

  function loadAllHistory() {
    const list = getSavedHistory();
    historyList.innerHTML = '';
    if (list.length === 0) {
      const emptyDiv = document.createElement('div');
      emptyDiv.className = 'activity-empty-state';
      emptyDiv.id = 'historyEmpty';
      emptyDiv.innerHTML = '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg><span>No transfers yet. Files you send or receive will appear here.</span>';
      historyList.appendChild(emptyDiv);
      if (historyCount) historyCount.textContent = '0 transfers';
      return;
    }

    // Render in reverse so prepend preserves order
    for (let i = list.length - 1; i >= 0; i--) {
      renderHistoryDOM(list[i]);
    }
    if (historyCount) historyCount.textContent = `${list.length} transfer${list.length > 1 ? 's' : ''}`;
  }

  function addHistoryItem(name, size, type, fileId = null) {
    const record = {
      name,
      size,
      type,
      fileId,
      time: Date.now()
    };
    saveHistoryToStorage(record);
    renderHistoryDOM(record);
    const list = getSavedHistory();
    if (historyCount) historyCount.textContent = `${list.length} transfer${list.length > 1 ? 's' : ''}`;
  }

  // Clear History Button
  if (btnHistoryClear) {
    btnHistoryClear.addEventListener('click', () => {
      localStorage.removeItem(STORAGE_KEY);
      loadAllHistory();
      showToast('Transfer history cleared 🗑️');
    });
  }

  // Initial load of saved history
  loadAllHistory();
  updateScannerState();

  function escapeHTML(str) {
    return String(str ?? '').replace(/[&<>'"]/g, 
      tag => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        "'": '&#39;',
        '"': '&quot;'
      }[tag] || tag)
    );
  }

  function fileEmoji(name, mime) {
    const ext = (String(name || '').split('.').pop() || '').toLowerCase();
    const m = String(mime || '');
    if (m.startsWith('image/') || /^(png|jpe?g|gif|webp|heic|heif|svg|bmp)$/.test(ext)) return '🖼️';
    if (m.startsWith('video/') || /^(mp4|mov|mkv|avi|webm|m4v)$/.test(ext)) return '🎬';
    if (m.startsWith('audio/') || /^(mp3|wav|m4a|aac|flac|ogg|opus)$/.test(ext)) return '🎵';
    if (ext === 'pdf') return '📕';
    if (/^(zip|rar|7z|tar|gz|bz2|xz)$/.test(ext)) return '📦';
    if (/^(apk|exe|msi|dmg|ipa|deb)$/.test(ext)) return '⚙️';
    if (/^(doc|docx|txt|rtf|md|odt)$/.test(ext)) return '📝';
    if (/^(xls|xlsx|csv|ods)$/.test(ext)) return '📊';
    if (/^(ppt|pptx|key|odp)$/.test(ext)) return '📽️';
    return '📄';
  }

  function formatBytes(bytes) {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  }

  function showToast(msg) {
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = msg;
    // Keep at most two toasts on screen so they never bury the page on small phones
    while (toastContainer.children.length >= 2) toastContainer.firstElementChild.remove();
    toastContainer.appendChild(toast);
    setTimeout(() => {
      toast.style.animation = 'toastOut 0.3s forwards';
      setTimeout(() => toast.remove(), 300);
    }, 3000);
  }

})();
