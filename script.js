(() => {
  "use strict";

  // ---------- Sound engine (synthesized, no audio files) ----------
  const Sound = (() => {
    let ctx = null;
    let muted = localStorage.getItem("chopsticks_muted") === "1";

    function getCtx() {
      if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
      if (ctx.state === "suspended") ctx.resume();
      return ctx;
    }

    function tone({ freq = 440, freqEnd = null, duration = 0.15, type = "sine", startTime = 0, volume = 0.18 }) {
      if (muted) return;
      const c = getCtx();
      const t0 = c.currentTime + startTime;
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t0);
      if (freqEnd !== null) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(freqEnd, 1), t0 + duration);
      }
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(volume, t0 + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
      osc.connect(gain).connect(c.destination);
      osc.start(t0);
      osc.stop(t0 + duration + 0.02);
    }

    function noiseBurst({ duration = 0.12, startTime = 0, volume = 0.15, filterFreq = 1200 }) {
      if (muted) return;
      const c = getCtx();
      const t0 = c.currentTime + startTime;
      const bufferSize = Math.max(1, Math.floor(c.sampleRate * duration));
      const buffer = c.createBuffer(1, bufferSize, c.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        data[i] = (Math.random() * 2 - 1) * (1 - i / bufferSize);
      }
      const noise = c.createBufferSource();
      noise.buffer = buffer;
      const filter = c.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = filterFreq;
      const gain = c.createGain();
      gain.gain.setValueAtTime(volume, t0);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
      noise.connect(filter).connect(gain).connect(c.destination);
      noise.start(t0);
    }

    return {
      select() { tone({ freq: 520, duration: 0.08, type: "triangle", volume: 0.14 }); },
      click() { tone({ freq: 380, duration: 0.05, type: "square", volume: 0.07 }); },
      attack() {
        tone({ freq: 220, duration: 0.09, type: "square", volume: 0.16 });
        noiseBurst({ duration: 0.08, startTime: 0.02, volume: 0.1, filterFreq: 1200 });
      },
      kill() {
        tone({ freq: 320, freqEnd: 55, duration: 0.42, type: "sawtooth", volume: 0.18 });
      },
      split() {
        tone({ freq: 440, freqEnd: 660, duration: 0.12, type: "sine", volume: 0.13 });
        tone({ freq: 660, freqEnd: 880, duration: 0.12, startTime: 0.08, type: "sine", volume: 0.13 });
      },
      error() {
        tone({ freq: 180, duration: 0.18, type: "square", volume: 0.11 });
      },
      win() {
        [523.25, 659.25, 783.99, 1046.5].forEach((f, i) =>
          tone({ freq: f, duration: 0.22, startTime: i * 0.12, type: "triangle", volume: 0.16 })
        );
      },
      lose() {
        [400, 340, 260, 180].forEach((f, i) =>
          tone({ freq: f, duration: 0.25, startTime: i * 0.13, type: "sawtooth", volume: 0.13 })
        );
      },
      toggleMute() {
        muted = !muted;
        localStorage.setItem("chopsticks_muted", muted ? "1" : "0");
        return muted;
      },
      isMuted() { return muted; },
    };
  })();

  // ---------- State ----------
  const rules = {
    rollover: true,
    allowSplit: true,
    allowRevive: true,
  };

  let state = null; // set by newGame()
  let vsCPU = false;

  function freshState() {
    return {
      hands: [[1, 1], [1, 1]], // hands[player][handIndex]
      current: 0,
      selected: null,          // { hand } index of attacker's own selected hand
      splitting: false,
      splitDraft: null,        // [a, b] while editing
      gameOver: false,
      winner: null,
      cpuThinking: false,
    };
  }

  function newGame() {
    state = freshState();
    render();
  }

  // ---------- Rule helpers ----------
  function isDead(v) { return v === 0; }

  function combine(a, b) {
    const total = a + b;
    if (rules.rollover) {
      const r = total % 5;
      return r; // 0 means dead
    }
    return total >= 5 ? 0 : total;
  }

  function aliveHands(playerHands) {
    return playerHands.map((v, i) => i).filter((i) => !isDead(playerHands[i]));
  }

  function isPlayerOut(playerHands) {
    return aliveHands(playerHands).length === 0;
  }

  function otherPlayer(p) { return p === 0 ? 1 : 0; }

  // Generate all distinct split arrangements for a player's two hands.
  function splitOptions(playerHands) {
    const total = playerHands[0] + playerHands[1];
    const current = [...playerHands].sort().join(",");
    const seen = new Set();
    const options = [];
    for (let a = 0; a <= 4; a++) {
      const b = total - a;
      if (b < 0 || b > 4) continue;
      if (!rules.allowRevive && (a === 0 || b === 0) && total > 0) {
        // if revive disallowed, skip arrangements that create a 0 from a nonzero unless total itself is 0
        // (only relevant when one hand was already alive and would become newly dead-> that's fine actually,
        // reviving means turning a currently-0 hand into nonzero; restrict that case specifically below)
      }
      const key = [a, b].sort().join(",");
      if (key === current) continue;
      if (seen.has(key)) continue;
      seen.add(key);
      // If revive is disallowed, forbid turning a currently-dead (0) hand into a nonzero value
      if (!rules.allowRevive) {
        const wouldRevive =
          (playerHands[0] === 0 && a !== 0) || (playerHands[1] === 0 && b !== 0);
        if (wouldRevive) continue;
      }
      options.push([a, b]);
    }
    return options;
  }

  // ---------- Actions ----------
  function attack(attackerPlayer, attackerHand, targetHand) {
    const target = otherPlayer(attackerPlayer);
    const attackVal = state.hands[attackerPlayer][attackerHand];
    const newVal = combine(state.hands[target][targetHand], attackVal);
    state.hands[target][targetHand] = newVal;
    if (newVal === 0) Sound.kill(); else Sound.attack();
    afterMove();
  }

  function applySplit(player, newHands) {
    state.hands[player] = newHands;
    Sound.split();
    afterMove();
  }

  function afterMove() {
    state.selected = null;
    state.splitting = false;
    state.splitDraft = null;

    if (isPlayerOut(state.hands[0])) {
      state.gameOver = true;
      state.winner = 1;
    } else if (isPlayerOut(state.hands[1])) {
      state.gameOver = true;
      state.winner = 0;
    } else {
      state.current = otherPlayer(state.current);
    }

    if (state.gameOver) {
      if (vsCPU && state.winner === 1) Sound.lose();
      else Sound.win();
    }

    render();

    if (!state.gameOver && vsCPU && state.current === 1) {
      state.cpuThinking = true;
      render();
      setTimeout(cpuMove, 650);
    }
  }

  // ---------- CPU AI ----------
  function getAllMoves(player) {
    const moves = [];
    const myHands = state.hands[player];
    const opp = otherPlayer(player);
    const oppHands = state.hands[opp];

    aliveHands(myHands).forEach((h) => {
      aliveHands(oppHands).forEach((t) => {
        moves.push({ type: "attack", hand: h, target: t });
      });
    });

    if (rules.allowSplit) {
      splitOptions(myHands).forEach((arr) => {
        moves.push({ type: "split", hands: arr });
      });
    }
    return moves;
  }

  function simulate(move, player) {
    const clone = {
      hands: [ [...state.hands[0]], [...state.hands[1]] ],
    };
    const opp = otherPlayer(player);
    if (move.type === "attack") {
      const attackVal = clone.hands[player][move.hand];
      clone.hands[opp][move.target] = combine(clone.hands[opp][move.target], attackVal);
    } else {
      clone.hands[player] = [...move.hands];
    }
    return clone;
  }

  function cpuMove() {
    if (state.gameOver) return;
    const player = 1;
    const opp = 0;
    const moves = getAllMoves(player);
    if (moves.length === 0) { state.cpuThinking = false; render(); return; }

    // 1. Winning move: opponent fully eliminated after this move.
    for (const m of moves) {
      const sim = simulate(m, player);
      if (isPlayerOut(sim.hands[opp])) {
        return finishCpuMove(m);
      }
    }

    // 2. Safe moves: after this move, opponent has no move that wins immediately.
    const safeMoves = moves.filter((m) => {
      const sim = simulate(m, player);
      const oppMoves = getAllMovesFor(sim, opp);
      return !oppMoves.some((om) => {
        const sim2 = simulateOn(sim, om, opp);
        return isPlayerOut(sim2.hands[player]);
      });
    });

    const pool = safeMoves.length > 0 ? safeMoves : moves;

    // 3. Prefer attacks that kill a hand.
    const killers = pool.filter((m) => {
      if (m.type !== "attack") return false;
      const sim = simulate(m, player);
      return isDead(sim.hands[opp][m.target]) && !isDead(state.hands[opp][m.target]);
    });

    const finalPool = killers.length > 0 ? killers : pool;
    const choice = finalPool[Math.floor(Math.random() * finalPool.length)];
    finishCpuMove(choice);
  }

  function getAllMovesFor(simState, player) {
    const moves = [];
    const myHands = simState.hands[player];
    const opp = otherPlayer(player);
    const oppHands = simState.hands[opp];
    aliveHands(myHands).forEach((h) => {
      aliveHands(oppHands).forEach((t) => {
        moves.push({ type: "attack", hand: h, target: t });
      });
    });
    if (rules.allowSplit) {
      splitOptions(myHands).forEach((arr) => {
        moves.push({ type: "split", hands: arr });
      });
    }
    return moves;
  }

  function simulateOn(simState, move, player) {
    const clone = { hands: [ [...simState.hands[0]], [...simState.hands[1]] ] };
    const opp = otherPlayer(player);
    if (move.type === "attack") {
      const attackVal = clone.hands[player][move.hand];
      clone.hands[opp][move.target] = combine(clone.hands[opp][move.target], attackVal);
    } else {
      clone.hands[player] = [...move.hands];
    }
    return clone;
  }

  function finishCpuMove(move) {
    state.cpuThinking = false;
    if (move.type === "attack") {
      attack(1, move.hand, move.target);
    } else {
      applySplit(1, move.hands);
    }
  }

  // ---------- Rendering ----------
  const el = (id) => document.getElementById(id);

  const handsTopEl = el("handsTop");
  const handsBottomEl = el("handsBottom");
  const messageEl = el("message");
  const splitBtn = el("splitBtn");
  const cancelBtn = el("cancelBtn");
  const splitPanel = el("splitPanel");
  const playerTopRow = el("playerTopRow");
  const playerBottomRow = el("playerBottomRow");
  const playerTopLabel = el("playerTopLabel");
  const playerBottomLabel = el("playerBottomLabel");

  function handEmoji(val) {
    if (val === 0) return "🖐️";
    return "✋";
  }

  function makeHandButton(player, idx, isBottom) {
    const btn = document.createElement("button");
    btn.className = "hand-btn";
    const val = state.hands[player][idx];
    const dead = isDead(val);
    if (dead) btn.classList.add("dead");

    const isMyTurnOwner = state.current === player;
    const isCpuTurn = vsCPU && state.current === 1;

    // Determine interactive role
    let selectable = false;
    let targetable = false;

    if (!state.gameOver && !state.cpuThinking && !isCpuTurn) {
      if (state.splitting) {
        // no direct hand clicks during split (uses stepper panel)
      } else if (!dead) {
        if (player === state.current && state.selected === null) {
          selectable = true;
        } else if (player === state.current && state.selected === idx) {
          btn.classList.add("selected");
        } else if (player !== state.current && state.selected !== null) {
          targetable = true;
        }
      }
    }

    if (selectable) btn.classList.add("selectable");
    if (targetable) btn.classList.add("targetable");

    btn.innerHTML = `
      <div class="emoji">${handEmoji(val)}</div>
      <div class="count">${dead ? "OUT" : val}</div>
    `;

    btn.disabled = dead && !targetable;

    btn.addEventListener("click", () => onHandClick(player, idx, { selectable, targetable }));
    return btn;
  }

  function onHandClick(player, idx, flags) {
    if (state.gameOver || state.cpuThinking || state.splitting) return;
    if (flags.selectable) {
      Sound.select();
      state.selected = idx;
      render();
    } else if (flags.targetable) {
      const attacker = state.current;
      attack(attacker, state.selected, idx);
    } else if (player === state.current && state.selected === idx) {
      state.selected = null;
      render();
    }
  }

  function render() {
    // hands
    handsTopEl.innerHTML = "";
    handsBottomEl.innerHTML = "";
    [0, 1].forEach((i) => handsTopEl.appendChild(makeHandButton(1, i, false)));
    [0, 1].forEach((i) => handsBottomEl.appendChild(makeHandButton(0, i, true)));

    playerTopRow.classList.toggle("active", state.current === 1 && !state.gameOver);
    playerBottomRow.classList.toggle("active", state.current === 0 && !state.gameOver);

    playerTopLabel.textContent = vsCPU ? "Computer 🤖" : "Player 2";
    playerBottomLabel.textContent = "Player 1";

    // message
    if (state.gameOver) {
      messageEl.textContent = "";
    } else if (state.cpuThinking) {
      messageEl.textContent = "Computer is thinking…";
    } else if (state.splitting) {
      messageEl.textContent = "Choose a new split, then confirm";
    } else if (state.selected !== null) {
      messageEl.textContent = `${playerName(state.current)}: tap an opponent's hand to attack`;
    } else {
      messageEl.textContent = `${playerName(state.current)}'s turn`;
    }

    // action buttons
    const isCpuTurn = vsCPU && state.current === 1;
    splitBtn.classList.toggle("hidden", state.splitting || isCpuTurn || state.gameOver);
    splitBtn.disabled = !rules.allowSplit;
    splitBtn.title = rules.allowSplit ? "" : "Splitting is disabled in settings";
    cancelBtn.classList.toggle("hidden", !(state.selected !== null || state.splitting));

    splitPanel.classList.toggle("hidden", !state.splitting);
    if (state.splitting) {
      el("splitValL").textContent = state.splitDraft[0] === 0 ? "OUT" : state.splitDraft[0];
      el("splitValR").textContent = state.splitDraft[1] === 0 ? "OUT" : state.splitDraft[1];
    }

    // win overlay
    const winOverlay = el("winOverlay");
    if (state.gameOver) {
      const name = state.winner === 0 ? "Player 1" : (vsCPU ? "Computer" : "Player 2");
      el("winText").textContent = `${name} wins! 🎉`;
      winOverlay.classList.remove("hidden");
    } else {
      winOverlay.classList.add("hidden");
    }
  }

  function playerName(p) {
    if (p === 0) return "Player 1";
    return vsCPU ? "Computer" : "Player 2";
  }

  // ---------- Split flow ----------
  function beginSplit() {
    if (state.gameOver || state.cpuThinking) return;
    if (!rules.allowSplit) return;
    if (vsCPU && state.current === 1) return;
    const total = state.hands[state.current][0] + state.hands[state.current][1];
    const options = splitOptions(state.hands[state.current]);
    if (options.length === 0) {
      Sound.error();
      messageEl.textContent = "No valid split available right now.";
      return;
    }
    Sound.click();
    state.selected = null;
    state.splitting = true;
    // start draft from current arrangement, will be nudged by steppers
    state.splitDraft = [...state.hands[state.current]];
    render();
  }

  function adjustSplit(side, delta) {
    if (!state.splitting) return;
    const total = state.hands[state.current][0] + state.hands[state.current][1];
    let [a, b] = state.splitDraft;
    if (side === "L") {
      let na = a + delta;
      if (na < 0 || na > 4) return;
      let nb = total - na;
      if (nb < 0 || nb > 4) return;
      state.splitDraft = [na, nb];
    } else {
      let nb = b + delta;
      if (nb < 0 || nb > 4) return;
      let na = total - nb;
      if (na < 0 || na > 4) return;
      state.splitDraft = [na, nb];
    }
    Sound.click();
    render();
  }

  function confirmSplit() {
    if (!state.splitting) return;
    const current = state.hands[state.current];
    const draft = state.splitDraft;
    const same = (draft[0] === current[0] && draft[1] === current[1]) ||
                 (draft[0] === current[1] && draft[1] === current[0]);
    if (same) {
      Sound.error();
      messageEl.textContent = "That's the same arrangement — choose a different split.";
      return;
    }
    if (!rules.allowRevive) {
      const wouldRevive =
        (current[0] === 0 && draft[0] !== 0) || (current[1] === 0 && draft[1] !== 0);
      if (wouldRevive) {
        Sound.error();
        messageEl.textContent = "Reviving a dead hand is disabled in settings.";
        return;
      }
    }
    applySplit(state.current, draft);
  }

  function cancelAction() {
    state.selected = null;
    state.splitting = false;
    state.splitDraft = null;
    render();
  }

  // ---------- Wiring ----------
  document.querySelectorAll("#startScreen [data-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      Sound.click();
      vsCPU = btn.dataset.mode === "cpu";
      el("startScreen").classList.add("hidden");
      el("gameScreen").classList.remove("hidden");
      newGame();
    });
  });

  el("howToPlayLink").addEventListener("click", () => { Sound.click(); el("settingsOverlay").classList.remove("hidden"); });
  el("settingsBtn").addEventListener("click", () => { Sound.click(); el("settingsOverlay").classList.remove("hidden"); });
  el("closeSettingsBtn").addEventListener("click", () => { Sound.click(); el("settingsOverlay").classList.add("hidden"); });

  const muteBtn = el("muteBtn");
  function refreshMuteIcon() { muteBtn.textContent = Sound.isMuted() ? "🔇" : "🔊"; }
  refreshMuteIcon();
  muteBtn.addEventListener("click", () => {
    Sound.toggleMute();
    refreshMuteIcon();
    if (!Sound.isMuted()) Sound.click();
  });

  el("rolloverToggle").addEventListener("change", (e) => {
    rules.rollover = e.target.checked;
    if (state) newGame();
  });
  el("splitToggle").addEventListener("change", (e) => {
    rules.allowSplit = e.target.checked;
    if (!rules.allowSplit) el("reviveToggle").disabled = true;
    else el("reviveToggle").disabled = false;
    if (state) newGame();
  });
  el("reviveToggle").addEventListener("change", (e) => {
    rules.allowRevive = e.target.checked;
    if (state) newGame();
  });

  splitBtn.addEventListener("click", beginSplit);
  cancelBtn.addEventListener("click", () => { Sound.click(); cancelAction(); });
  el("confirmSplitBtn").addEventListener("click", confirmSplit);
  el("splitMinusL").addEventListener("click", () => adjustSplit("L", -1));
  el("splitPlusL").addEventListener("click", () => adjustSplit("L", 1));
  el("splitMinusR").addEventListener("click", () => adjustSplit("R", -1));
  el("splitPlusR").addEventListener("click", () => adjustSplit("R", 1));

  el("newGameBtn").addEventListener("click", () => {
    Sound.click();
    newGame();
  });
  el("playAgainBtn").addEventListener("click", () => {
    Sound.click();
    el("winOverlay").classList.add("hidden");
    newGame();
  });

})();
