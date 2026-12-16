/* ==========================================================================
   Sola — Morning Wellness Companion Logic
   Offline-first, localStorage persistence, zero external dependencies
   ========================================================================== */

(() => {
  'use strict';

  const STORAGE_KEY = 'sola_morning_state_v1';
  const CAFFEINE_CUTOFF_MINUTES = 528; // 8.8 hours (Gardiner et al., 2023)
  const SHIFT_STEPS = [
    '02:00', '01:30', '01:15', '01:00', '00:45',
    '00:30', '00:15', '00:00', '23:45', '23:30'
  ];
  const MOOD_EMOJIS = { 1: '🌫️', 2: '☁️', 3: '⛅', 4: '🌤️', 5: '☀️' };
  const DAY_NAMES = ['日', '月', '火', '水', '木', '金', '土'];

  const DEFAULT_STATE = {
    settings: {
      targetBedtime: '01:30',
      targetWake: '07:30',
      baselineJetlagHours: 3.0
    },
    setup: {
      smartLightDawn: false,
      appleWatchSleep: false,
      pwaInstall: false
    },
    latestSpark: '',
    records: {}
  };

  let state = loadState();
  let activeTab = 'today';
  let activePhase = detectCurrentPhase();
  let isEditingMorningSpark = false;

  // ---------- Date & Time Helpers (Local Timezone) ----------

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function toDateKey(date) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }

  function shiftDate(date, days) {
    const d = new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
    return d;
  }

  function getTodayKey() {
    return toDateKey(new Date());
  }

  function getYesterdayKey() {
    return toDateKey(shiftDate(new Date(), -1));
  }

  // Between 00:00 and 03:59, the "night ritual" belongs to the evening before waking
  function getNightCycleKey(now = new Date()) {
    if (now.getHours() < 4) {
      return toDateKey(shiftDate(now, -1));
    }
    return toDateKey(now);
  }

  function detectCurrentPhase(now = new Date()) {
    const h = now.getHours();
    if (h >= 4 && h < 11) return 'morning';
    if (h >= 11 && h < 20) return 'day';
    return 'night';
  }

  function timeStrToMinutes(str) {
    if (!str || !str.includes(':')) return 0;
    const [h, m] = str.split(':').map(Number);
    return h * 60 + m;
  }

  function minutesToTimeStr(mins) {
    const normalized = ((mins % 1440) + 1440) % 1440;
    const h = Math.floor(normalized / 60);
    const m = normalized % 60;
    return `${pad2(h)}:${pad2(m)}`;
  }

  function formatNowClock(now = new Date()) {
    return `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
  }

  function formatJapaneseDate(now = new Date()) {
    return `${now.getMonth() + 1}月${now.getDate()}日（${DAY_NAMES[now.getDay()]}）`;
  }

  function calcCaffeineCutoffMinutes(bedtimeStr) {
    const bedMin = timeStrToMinutes(bedtimeStr);
    return ((bedMin - CAFFEINE_CUTOFF_MINUTES) % 1440 + 1440) % 1440;
  }

  // Compare actual bedtime (HH:MM) to target bedtime (HH:MM) on an evening timeline (18:00 = 0 .. 06:00 = 720)
  function toEveningOffset(timeStr) {
    const m = timeStrToMinutes(timeStr);
    return m >= 1080 ? m - 1080 : m + 360;
  }

  // ---------- Storage ----------

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return structuredClone(DEFAULT_STATE);
      const parsed = JSON.parse(raw);
      return {
        settings: { ...DEFAULT_STATE.settings, ...(parsed.settings || {}) },
        setup: { ...DEFAULT_STATE.setup, ...(parsed.setup || {}) },
        latestSpark: typeof parsed.latestSpark === 'string' ? parsed.latestSpark : '',
        records: parsed.records && typeof parsed.records === 'object' ? parsed.records : {}
      };
    } catch (_) {
      return structuredClone(DEFAULT_STATE);
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) {}
  }

  function ensureRecord(dateKey) {
    if (!state.records[dateKey]) {
      state.records[dateKey] = {
        wakeTime: '',
        mood: 0,
        sparkDone: false,
        morningLight: false,
        steadyBreakfast: false,
        caffeineOk: false,
        dayMove: false,
        tomorrowSpark: '',
        goodnightAt: ''
      };
    }
    return state.records[dateKey];
  }

  // ---------- Toast ----------

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('is-visible'), 2300);
  }

  // ---------- Phase & Tab Switching ----------

  function setPhase(phase) {
    activePhase = phase;
    document.body.setAttribute('data-phase', phase);

    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      const colors = { morning: '#FDFBF7', day: '#FAFBF9', night: '#F6F2EB' };
      themeMeta.setAttribute('content', colors[phase] || '#FDFBF7');
    }

    document.querySelectorAll('.phase-btn').forEach(btn => {
      const isSelected = btn.dataset.phaseTarget === phase;
      btn.setAttribute('aria-selected', String(isSelected));
    });

    document.getElementById('panelMorning').classList.toggle('hidden', phase !== 'morning');
    document.getElementById('panelDay').classList.toggle('hidden', phase !== 'day');
    document.getElementById('panelNight').classList.toggle('hidden', phase !== 'night');

    renderToday();
  }

  function setTab(tab) {
    activeTab = tab;
    const views = {
      today: 'viewToday',
      records: 'viewRecords',
      setup: 'viewSetup'
    };

    Object.entries(views).forEach(([key, id]) => {
      document.getElementById(id).classList.toggle('is-active', key === tab);
    });

    document.querySelectorAll('.nav-tab').forEach(btn => {
      if (btn.dataset.tab === tab) {
        btn.setAttribute('aria-current', 'page');
      } else {
        btn.removeAttribute('aria-current');
      }
    });

    const switcher = document.getElementById('phaseSwitcher');
    switcher.style.visibility = tab === 'today' ? 'visible' : 'hidden';

    window.scrollTo(0, 0);

    if (tab === 'today') renderToday();
    if (tab === 'records') renderRecords();
    if (tab === 'setup') renderSetup();
  }

  // ---------- Render: Today ----------

  function getActiveMorningSpark() {
    const yKey = getYesterdayKey();
    const tKey = getTodayKey();
    const yRec = state.records[yKey];
    const tRec = state.records[tKey];
    if (tRec && tRec.customMorningSpark) return tRec.customMorningSpark;
    if (yRec && yRec.tomorrowSpark) return yRec.tomorrowSpark;
    if (state.latestSpark) return state.latestSpark;
    return '';
  }

  function renderToday() {
    document.getElementById('headerDate').textContent = formatJapaneseDate();

    const todayKey = getTodayKey();
    const todayRec = ensureRecord(todayKey);
    const nightKey = getNightCycleKey();
    const nightRec = ensureRecord(nightKey);

    // --- MORNING ---
    const spark = getActiveMorningSpark();
    const sparkTextEl = document.getElementById('morningSparkText');
    const sparkEditor = document.getElementById('morningSparkEditor');
    const sparkInput = document.getElementById('morningSparkInput');
    const sparkDoneBtn = document.getElementById('morningSparkDoneBtn');
    const sparkEditBtn = document.getElementById('morningSparkEditBtn');

    if (isEditingMorningSpark) {
      sparkTextEl.classList.add('hidden');
      sparkEditor.classList.remove('hidden');
      sparkDoneBtn.textContent = '保存する';
      sparkDoneBtn.classList.remove('is-done');
      sparkEditBtn.textContent = 'キャンセル';
    } else {
      sparkTextEl.classList.remove('hidden');
      sparkEditor.classList.add('hidden');
      if (spark) {
        sparkTextEl.textContent = `「${spark}」`;
        sparkTextEl.classList.remove('is-empty');
        sparkDoneBtn.textContent = todayRec.sparkDone
          ? '✓ 今朝のやりたいこと、できた！'
          : '今朝のやりたいことを始める';
        sparkDoneBtn.classList.toggle('is-done', Boolean(todayRec.sparkDone));
        sparkEditBtn.textContent = '書き換える';
      } else {
        sparkTextEl.textContent = 'まだセットされていません。今朝ちょっと楽しみなことを1行書いてみよう。';
        sparkTextEl.classList.add('is-empty');
        sparkDoneBtn.textContent = '今朝やりたいことを書く';
        sparkDoneBtn.classList.remove('is-done');
        sparkEditBtn.textContent = '';
      }
      sparkEditBtn.classList.toggle('hidden', !spark);
    }

    // Wake time & mood
    const wakeInput = document.getElementById('wakeTimeInput');
    wakeInput.value = todayRec.wakeTime || state.settings.targetWake;

    document.querySelectorAll('.mood-btn').forEach(btn => {
      const val = Number(btn.dataset.mood);
      btn.setAttribute('aria-pressed', String(todayRec.mood === val));
    });

    // Morning 2 checks
    const lightBtn = document.getElementById('checkLightBtn');
    const breakfastBtn = document.getElementById('checkBreakfastBtn');
    lightBtn.setAttribute('aria-pressed', String(Boolean(todayRec.morningLight)));
    breakfastBtn.setAttribute('aria-pressed', String(Boolean(todayRec.steadyBreakfast)));
    const mCount = (todayRec.morningLight ? 1 : 0) + (todayRec.steadyBreakfast ? 1 : 0);
    document.getElementById('morningCheckCount').textContent = `${mCount} / 2`;

    // --- DAYTIME ---
    renderCaffeineCountdown(todayRec);
    document.getElementById('checkCaffeineBtn').setAttribute('aria-pressed', String(Boolean(todayRec.caffeineOk)));
    document.getElementById('checkMoveBtn').setAttribute('aria-pressed', String(Boolean(todayRec.dayMove)));

    // --- NIGHT ---
    const tomorrowInput = document.getElementById('tomorrowSparkInput');
    if (document.activeElement !== tomorrowInput) {
      tomorrowInput.value = nightRec.tomorrowSpark || '';
    }

    const goodnightBtn = document.getElementById('goodnightBtn');
    goodnightBtn.textContent = nightRec.goodnightAt
      ? `✓ おやすみ済み（${nightRec.goodnightAt}）・画面を閉じる`
      : 'おやすみ（スマホを置く）';
    goodnightBtn.classList.toggle('is-done', Boolean(nightRec.goodnightAt));

    renderShiftLadder();
  }

  function renderCaffeineCountdown(todayRec) {
    const cutoffMin = calcCaffeineCutoffMinutes(state.settings.targetBedtime);
    const cutoffStr = minutesToTimeStr(cutoffMin);
    document.getElementById('caffeineCutoffClock').textContent = `${cutoffStr} まで`;

    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const wakeMin = timeStrToMinutes(todayRec.wakeTime || state.settings.targetWake);

    const statusEl = document.getElementById('caffeineCountdownText');
    const fillEl = document.getElementById('caffeineProgressFill');
    const helperEl = document.getElementById('caffeineHelperText');

    const diff = cutoffMin - nowMin;
    if (diff > 0) {
      const h = Math.floor(diff / 60);
      const m = diff % 60;
      statusEl.textContent = h > 0 ? `あと ${h}時間${m}分` : `あと ${m}分`;
      statusEl.classList.remove('is-passed');

      const span = Math.max(60, cutoffMin - wakeMin);
      const elapsed = Math.max(0, Math.min(span, nowMin - wakeMin));
      fillEl.style.width = `${Math.round((elapsed / span) * 100)}%`;
      fillEl.classList.remove('is-sage');
      helperEl.textContent = `目標就寝 ${state.settings.targetBedtime} から逆算した、深い眠りを守る締切です。`;
    } else {
      statusEl.textContent = '締切を過ぎました';
      statusEl.classList.add('is-passed');
      fillEl.style.width = '100%';
      fillEl.classList.add('is-sage');
      helperEl.textContent = 'ここからはノンカフェインに切り替えると、今夜の眠りがぐっと深くなります。';
    }
  }

  function renderShiftLadder() {
    const target = state.settings.targetBedtime;
    document.getElementById('nightTargetSummary').textContent = `目標 ${target} 就寝`;

    const ladderEl = document.getElementById('shiftLadder');
    const currentIdx = SHIFT_STEPS.indexOf(target);
    ladderEl.innerHTML = '';

    // Show a focused window of steps so it's clean & motivating
    const startIdx = Math.max(0, (currentIdx >= 0 ? currentIdx : 1) - 1);
    const slice = SHIFT_STEPS.slice(startIdx, startIdx + 6);

    slice.forEach(step => {
      const idx = SHIFT_STEPS.indexOf(step);
      const span = document.createElement('span');
      span.className = 'shift-step';
      if (step === target) span.classList.add('is-current');
      else if (currentIdx >= 0 && idx < currentIdx) span.classList.add('is-passed');
      span.textContent = step;
      ladderEl.appendChild(span);
    });

    // Check if user hit target bedtime >= 3 times recently to suggest advancing 15 min
    const targetOff = toEveningOffset(target);
    const hits = Object.values(state.records).filter(rec => {
      if (!rec.goodnightAt) return false;
      return toEveningOffset(rec.goodnightAt) <= targetOff + 15;
    }).length;

    const nudgeEl = document.getElementById('shiftAdvanceNudge');
    const nextStep = currentIdx >= 0 && currentIdx < SHIFT_STEPS.length - 1
      ? SHIFT_STEPS[currentIdx + 1]
      : null;

    if (hits >= 3 && nextStep) {
      document.getElementById('shiftNudgeText').textContent =
        `${hits}日達成！目標就寝を ${nextStep} に15分だけ進めてみる？`;
      nudgeEl.classList.remove('hidden');
    } else {
      nudgeEl.classList.add('hidden');
    }
  }

  // ---------- Render: Records ----------

  function renderRecords() {
    document.getElementById('settingTargetBedtime').value = state.settings.targetBedtime;
    document.getElementById('settingTargetWake').value = state.settings.targetWake;

    // 1. Weekday vs Weekend wake difference
    const weekdayWakes = [];
    const weekendWakes = [];
    let ritualCount = 0;

    Object.entries(state.records).forEach(([dateKey, rec]) => {
      if (rec.goodnightAt) ritualCount++;
      if (!rec.wakeTime) return;
      const [y, m, d] = dateKey.split('-').map(Number);
      const day = new Date(y, m - 1, d).getDay();
      const mins = timeStrToMinutes(rec.wakeTime);
      if (day === 0 || day === 6) weekendWakes.push(mins);
      else weekdayWakes.push(mins);
    });

    const jetlagEl = document.getElementById('statJetlag');
    const jetlagNote = document.getElementById('statJetlagNote');

    if (weekdayWakes.length > 0 && weekendWakes.length > 0) {
      const avgWd = weekdayWakes.reduce((a, b) => a + b, 0) / weekdayWakes.length;
      const avgWe = weekendWakes.reduce((a, b) => a + b, 0) / weekendWakes.length;
      const diffHours = Math.abs(avgWe - avgWd) / 60;
      jetlagEl.textContent = `${diffHours.toFixed(1)}h`;
      jetlagNote.textContent = diffHours <= 1.0
        ? '目標クリア！体内時計が安定中'
        : `初期 3.0h → 現在 ${diffHours.toFixed(1)}h`;
    } else {
      jetlagEl.textContent = `${state.settings.baselineJetlagHours.toFixed(1)}h`;
      jetlagNote.textContent = '初期値（平日・休日の記録で更新）';
    }

    document.getElementById('statRitualStreak').textContent = `${ritualCount}日`;

    // 2. Personal insight
    renderPersonalInsight();

    // 3. Last 7 days chart & log
    const days = [];
    const today = new Date();
    for (let i = 6; i >= 0; i--) {
      const d = shiftDate(today, -i);
      const key = toDateKey(d);
      days.push({
        key,
        label: i === 0 ? '今日' : DAY_NAMES[d.getDay()],
        shortDate: `${d.getMonth() + 1}/${d.getDate()}(${DAY_NAMES[d.getDay()]})`,
        rec: state.records[key] || null
      });
    }

    renderEnergyChart(days);

    const listEl = document.getElementById('weekLogList');
    listEl.innerHTML = '';
    [...days].reverse().forEach(item => {
      const r = item.rec;
      const row = document.createElement('div');
      row.className = 'week-log-row';
      const moodIcon = r && r.mood ? MOOD_EMOJIS[r.mood] : '—';
      const wakeTxt = r && r.wakeTime ? r.wakeTime : '--:--';
      row.innerHTML = `
        <span class="log-date">${item.shortDate}</span>
        <span class="log-wake">${wakeTxt}</span>
        <span aria-label="調子">${moodIcon}</span>
        <span class="log-dots" title="おやすみ / 運動 / カフェイン / 朝の光と朝食">
          <span class="habit-dot ${r && r.goodnightAt ? 'is-on' : ''}"></span>
          <span class="habit-dot ${r && r.dayMove ? 'is-on' : ''}"></span>
          <span class="habit-dot ${r && r.caffeineOk ? 'is-on' : ''}"></span>
          <span class="habit-dot ${r && (r.morningLight || r.steadyBreakfast) ? 'is-on' : ''}"></span>
        </span>
      `;
      listEl.appendChild(row);
    });
  }

  function renderPersonalInsight() {
    const insightEl = document.getElementById('personalInsight');
    const entries = Object.entries(state.records).filter(([, r]) => r.mood > 0);
    if (entries.length < 3) {
      insightEl.textContent =
        'まずは3日だけ、朝の調子と「おやすみ」を記録してみよう。自分の身体に一番効く習慣が見えてきます。';
      return;
    }

    const avgMood = entries.reduce((sum, [, r]) => sum + r.mood, 0) / entries.length;
    const withMove = [];
    const withGoodnight = [];

    entries.forEach(([key, r]) => {
      const [y, m, d] = key.split('-').map(Number);
      const prevKey = toDateKey(shiftDate(new Date(y, m - 1, d), -1));
      const prev = state.records[prevKey];
      if (prev && prev.dayMove) withMove.push(r.mood);
      if (prev && prev.goodnightAt) withGoodnight.push(r.mood);
    });

    if (withGoodnight.length >= 2) {
      const gAvg = withGoodnight.reduce((a, b) => a + b, 0) / withGoodnight.length;
      insightEl.textContent =
        `「おやすみ儀式」をした翌朝の平均調子は ${gAvg.toFixed(1)} / 5.0（全体平均 ${avgMood.toFixed(1)}）。夜のスマホ切り上げが効いています！`;
      return;
    }

    if (withMove.length >= 2) {
      const mAvg = withMove.reduce((a, b) => a + b, 0) / withMove.length;
      insightEl.textContent =
        `前日に15分動いた翌朝の平均調子は ${mAvg.toFixed(1)} / 5.0。デスクワークの合間の軽い運動が朝の軽さにつながっています。`;
      return;
    }

    insightEl.textContent =
      `これまでの平均的な朝の調子は ${avgMood.toFixed(1)} / 5.0。記録が増えるほど、自分に効くパターンがはっきり見えてきます。`;
  }

  function renderEnergyChart(days) {
    const wrap = document.getElementById('energyChartWrap');
    const w = 440;
    const h = 136;
    const padX = 28;
    const padTop = 18;
    const padBottom = 28;
    const usableW = w - padX * 2;
    const usableH = h - padTop - padBottom;

    const points = days.map((d, i) => {
      const x = padX + (usableW * i) / (days.length - 1);
      const mood = d.rec && d.rec.mood ? d.rec.mood : null;
      const y = mood ? padTop + usableH * (1 - (mood - 1) / 4) : null;
      return { x, y, mood, label: d.label };
    });

    const validPts = points.filter(p => p.y !== null);
    let pathD = '';
    validPts.forEach((p, idx) => {
      pathD += `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)} `;
    });

    const gridLines = [1, 3, 5].map(level => {
      const gy = padTop + usableH * (1 - (level - 1) / 4);
      return `<line x1="${padX}" y1="${gy.toFixed(1)}" x2="${w - padX}" y2="${gy.toFixed(1)}" stroke="hsla(28,25%,55%,0.16)" stroke-dasharray="3 4" />`;
    }).join('');

    const dots = points.map(p => {
      const labelSvg = `<text x="${p.x.toFixed(1)}" y="${h - 6}" text-anchor="middle" font-size="11.5" fill="hsl(26,9%,52%)" font-family="inherit">${p.label}</text>`;
      if (p.y === null) {
        return `<circle cx="${p.x.toFixed(1)}" cy="${(padTop + usableH).toFixed(1)}" r="3.5" fill="hsla(28,25%,55%,0.22)" />${labelSvg}`;
      }
      return `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="5.5" fill="hsl(21,78%,50%)" stroke="#fff" stroke-width="2" />${labelSvg}`;
    }).join('');

    wrap.innerHTML = `
      <svg viewBox="0 0 ${w} ${h}" width="100%" style="display:block; max-width: 100%; height: auto;" role="img" aria-label="直近7日間の朝の調子グラフ">
        ${gridLines}
        ${pathD ? `<path d="${pathD}" fill="none" stroke="hsl(21,78%,50%)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />` : ''}
        ${dots}
      </svg>
    `;
  }

  // ---------- Render: Setup ----------

  function renderSetup() {
    const keys = ['smartLightDawn', 'appleWatchSleep', 'pwaInstall'];
    let done = 0;
    document.querySelectorAll('[data-setup]').forEach(btn => {
      const k = btn.dataset.setup;
      const val = Boolean(state.setup[k]);
      btn.setAttribute('aria-pressed', String(val));
      if (val) done++;
    });
    document.getElementById('setupCount').textContent = `${done} / ${keys.length}`;
  }

  // ---------- Event Listeners ----------

  function bindEvents() {
    // Phase switcher
    document.querySelectorAll('.phase-btn').forEach(btn => {
      btn.addEventListener('click', () => setPhase(btn.dataset.phaseTarget));
    });

    // Bottom navigation
    document.querySelectorAll('.nav-tab').forEach(btn => {
      btn.addEventListener('click', () => setTab(btn.dataset.tab));
    });

    // Morning Spark Done / Create / Save
    document.getElementById('morningSparkDoneBtn').addEventListener('click', () => {
      const todayRec = ensureRecord(getTodayKey());
      const currentSpark = getActiveMorningSpark();

      if (isEditingMorningSpark) {
        const val = document.getElementById('morningSparkInput').value.trim();
        todayRec.customMorningSpark = val;
        if (val) state.latestSpark = val;
        isEditingMorningSpark = false;
        saveState();
        renderToday();
        showToast('今朝やりたいことを保存しました');
        return;
      }

      if (!currentSpark) {
        isEditingMorningSpark = true;
        document.getElementById('morningSparkInput').value = '';
        renderToday();
        document.getElementById('morningSparkInput').focus();
        return;
      }

      todayRec.sparkDone = !todayRec.sparkDone;
      if (!todayRec.wakeTime) todayRec.wakeTime = formatNowClock();
      saveState();
      renderToday();
      showToast(todayRec.sparkDone ? 'いい朝のスタート！☀️' : 'チェックを外しました');
    });

    document.getElementById('morningSparkEditBtn').addEventListener('click', () => {
      if (isEditingMorningSpark) {
        isEditingMorningSpark = false;
        renderToday();
      } else {
        isEditingMorningSpark = true;
        document.getElementById('morningSparkInput').value = getActiveMorningSpark();
        renderToday();
        document.getElementById('morningSparkInput').focus();
      }
    });

    // Morning mood
    document.querySelectorAll('.mood-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const todayRec = ensureRecord(getTodayKey());
        todayRec.mood = Number(btn.dataset.mood);
        if (!todayRec.wakeTime) {
          todayRec.wakeTime = formatNowClock();
        }
        saveState();
        renderToday();
        showToast('今朝の調子を記録しました');
      });
    });

    // Wake time manual edit
    document.getElementById('wakeTimeInput').addEventListener('change', e => {
      const todayRec = ensureRecord(getTodayKey());
      todayRec.wakeTime = e.target.value;
      saveState();
      showToast(`起床時刻を ${e.target.value} に更新しました`);
    });

    // Habit toggles (morning & day)
    document.querySelectorAll('[data-habit]').forEach(btn => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.habit;
        const todayRec = ensureRecord(getTodayKey());
        todayRec[key] = !todayRec[key];
        saveState();
        renderToday();
      });
    });

    // Night presets
    document.querySelectorAll('.preset-chip').forEach(chip => {
      chip.addEventListener('click', () => {
        const input = document.getElementById('tomorrowSparkInput');
        input.value = chip.dataset.preset;
        const nightRec = ensureRecord(getNightCycleKey());
        nightRec.tomorrowSpark = input.value;
        state.latestSpark = input.value;
        saveState();
      });
    });

    document.getElementById('tomorrowSparkInput').addEventListener('input', e => {
      const nightRec = ensureRecord(getNightCycleKey());
      nightRec.tomorrowSpark = e.target.value;
      state.latestSpark = e.target.value;
      saveState();
    });

    // Goodnight Ritual button
    document.getElementById('goodnightBtn').addEventListener('click', () => {
      const inputVal = document.getElementById('tomorrowSparkInput').value.trim();
      const nightRec = ensureRecord(getNightCycleKey());
      nightRec.tomorrowSpark = inputVal;
      if (inputVal) state.latestSpark = inputVal;
      nightRec.goodnightAt = formatNowClock();
      saveState();
      renderToday();

      const curtainTitle = document.getElementById('curtainTitle');
      const curtainSub = document.getElementById('curtainSub');
      curtainTitle.textContent = inputVal
        ? `明日の朝は「${inputVal}」から始めよう`
        : '明日の朝も、軽やかに目を覚まそう';
      curtainSub.textContent = `目標起床 ${state.settings.targetWake}。スマホを伏せて、おやすみなさい。`;
      document.getElementById('goodnightCurtain').classList.add('is-open');
    });

    document.getElementById('closeCurtainBtn').addEventListener('click', () => {
      document.getElementById('goodnightCurtain').classList.remove('is-open');
    });

    // Advance shift target by 15 min
    document.getElementById('advanceShiftBtn').addEventListener('click', () => {
      const idx = SHIFT_STEPS.indexOf(state.settings.targetBedtime);
      if (idx >= 0 && idx < SHIFT_STEPS.length - 1) {
        state.settings.targetBedtime = SHIFT_STEPS[idx + 1];
        saveState();
        renderToday();
        showToast(`目標就寝を ${state.settings.targetBedtime} に進めました！`);
      }
    });

    // Settings
    document.getElementById('settingTargetBedtime').addEventListener('change', e => {
      if (!e.target.value) return;
      state.settings.targetBedtime = e.target.value;
      saveState();
      showToast(`目標就寝を ${e.target.value} に更新しました`);
    });

    document.getElementById('settingTargetWake').addEventListener('change', e => {
      if (!e.target.value) return;
      state.settings.targetWake = e.target.value;
      saveState();
      showToast(`目標起床を ${e.target.value} に更新しました`);
    });

    // Export / Import JSON backup
    document.getElementById('exportDataBtn').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `sola-backup-${getTodayKey()}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('バックアップを保存しました');
    });

    document.getElementById('importDataBtn').addEventListener('click', () => {
      document.getElementById('importFileInput').click();
    });

    document.getElementById('importFileInput').addEventListener('change', e => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          if (!parsed || typeof parsed !== 'object') throw new Error('invalid');
          state = {
            settings: { ...DEFAULT_STATE.settings, ...(parsed.settings || {}) },
            setup: { ...DEFAULT_STATE.setup, ...(parsed.setup || {}) },
            latestSpark: typeof parsed.latestSpark === 'string' ? parsed.latestSpark : '',
            records: parsed.records && typeof parsed.records === 'object' ? parsed.records : {}
          };
          saveState();
          renderRecords();
          showToast('データを復元しました');
        } catch (_) {
          showToast('バックアップファイルを読み込めませんでした');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    // Setup checklist toggles
    document.querySelectorAll('[data-setup]').forEach(btn => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.setup;
        state.setup[k] = !state.setup[k];
        saveState();
        renderSetup();
      });
    });
  }

  // ---------- Init ----------

  function init() {
    bindEvents();
    setPhase(activePhase);
    setTab('today');

    // Update daytime countdown gently every 30s
    setInterval(() => {
      if (activeTab === 'today' && activePhase === 'day') {
        renderCaffeineCountdown(ensureRecord(getTodayKey()));
      }
    }, 30000);

    // Register Service Worker for offline PWA support
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
      });
    }
  }

  init();
})();
