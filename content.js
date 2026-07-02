/* ===========================================================
   TransLens — content.js
   Injected into every page (see manifest.json content_scripts).

   FLOATING QUICK-TRANSLATE BOX ("tl-box-*" elements, Alt+Q)
   A small persistent text-in/text-out translate box you can type
   or paste into. See the QuickBox section below.
   =========================================================== */

"use strict";

console.log("%c[TransLens] content.js build 20260630-095414 loaded", "color:#5b8cff;font-weight:bold");

(() => {
  if (window.__transLensInjected) {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (msg && msg.type === "TL_TOGGLE_QUICK_BOX") {
        window.__transLensToggleQuickBox && window.__transLensToggleQuickBox();
        sendResponse(true);
      }
    });
    return;
  }
  window.__transLensInjected = true;

  // chrome.runtime.sendMessage throws "Extension context invalidated"
  // once the extension has been reloaded/updated while this page is
  // still open (normal during development). Wrap every call so we
  // surface one clear message instead of letting it look broken.
  async function safeSendMessage(payload) {
    try {
      return await chrome.runtime.sendMessage(payload);
    } catch (err) {
      const msg = String((err && err.message) || err);
      if (msg.includes("Extension context invalidated")) {
        throw new Error("تم تحديث الإضافة — رجاءً أعد تحميل الصفحة (F5) لإعادة الاتصال.");
      }
      throw err;
    }
  }

  // Robust clipboard copy: tries the modern Clipboard API first, and
  // falls back to the older execCommand approach (some pages restrict
  // navigator.clipboard for cross-origin/iframe/permission reasons).
  async function copyTextToClipboard(text) {
    if (!text) return false;
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.documentElement.appendChild(ta);
        ta.focus();
        ta.select();
        const ok = document.execCommand("copy");
        ta.remove();
        return ok;
      } catch (_) {
        return false;
      }
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === "TL_TOGGLE_QUICK_BOX") {
      toggleQuickBox();
      sendResponse(true);
    }
  });

  function escapeHtml(str) {
    const div = document.createElement("div");
    div.textContent = str == null ? "" : String(str);
    return div.innerHTML;
  }

  /* ===========================================================
     Shared: small "copied!" toast notification
     =========================================================== */

  let toastEl = null;
  let toastHideTimer = null;

  function showToast(message) {
    if (!toastEl) {
      toastEl = document.createElement("div");
      toastEl.id = "tl-toast";
      document.documentElement.appendChild(toastEl);
    }
    toastEl.innerHTML = `<span class="tl-toast-check">✓</span><span>${escapeHtml(message)}</span>`;
    // Force reflow so retriggering the animation works on rapid repeats.
    void toastEl.offsetWidth;
    toastEl.classList.add("tl-toast-show");

    clearTimeout(toastHideTimer);
    toastHideTimer = setTimeout(() => {
      toastEl.classList.remove("tl-toast-show");
    }, 1600);
  }

  /* ===========================================================
     SHORTCUT SETTINGS
     "Tab" toggles the quick box's translation direction (Arabic <->
     English), only while the box is open. "Ctrl" (tapped once, alone)
     clears the box's text. Both work
     regardless of whether the OS keyboard layout is set to Arabic or
     English, since they only ever look at the physical key code (see
     modules/shortcut-manager.js). Either behavior can be turned off
     from the extension's settings panel without touching any code.
     =========================================================== */

  const SHORTCUT_SETTINGS_DEFAULTS = {
    tlEnableCtrlClear: true,
    tlEnableTabSwap: true
  };
  let shortcutSettings = { ...SHORTCUT_SETTINGS_DEFAULTS };

  async function loadShortcutSettings() {
    try {
      const stored = await chrome.storage.sync.get([
        ...Object.keys(SHORTCUT_SETTINGS_DEFAULTS),
        "tlEnableCtrlCtrlSwap" // legacy key, pre-Tab-swap versions
      ]);
      shortcutSettings = {
        tlEnableCtrlClear:
          stored.tlEnableCtrlClear !== undefined ? stored.tlEnableCtrlClear : SHORTCUT_SETTINGS_DEFAULTS.tlEnableCtrlClear,
        tlEnableTabSwap:
          stored.tlEnableTabSwap !== undefined
            ? stored.tlEnableTabSwap
            : stored.tlEnableCtrlCtrlSwap !== undefined
            ? stored.tlEnableCtrlCtrlSwap // carry over the old Ctrl-Ctrl preference
            : SHORTCUT_SETTINGS_DEFAULTS.tlEnableTabSwap
      };
    } catch (_) {
      // storage unavailable for some reason — keep defaults
    }
  }
  loadShortcutSettings();

  // Live-update if the user flips a toggle in the popup settings while
  // this page is already open — no reload needed.
  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "sync") return;
      if (changes.tlEnableCtrlClear) shortcutSettings.tlEnableCtrlClear = changes.tlEnableCtrlClear.newValue;
      if (changes.tlEnableTabSwap) shortcutSettings.tlEnableTabSwap = changes.tlEnableTabSwap.newValue;
    });
  }

  /* ===========================================================
     AUTO-TRANSLATE ON SELECTION
     When the user selects text on any page, a small transparent
     bubble appears near the selection with the translation,
     no copying or opening the extension needed. Toggleable from
     the popup's settings panel (tlEnableSelectionTranslate).
     =========================================================== */

  const SEL_DEBOUNCE_MS = 350;
  const SEL_MIN_LEN = 1;
  const SEL_MAX_LEN = 2000;

  let selEnabled = true;
  let pronounceEnabled = true;
  let selRoot = null;
  let selDebounceTimer = null;
  let selActiveRequestId = 0;
  let selLastText = "";

  async function loadSelectionSetting() {
    try {
      const stored = await chrome.storage.sync.get(["tlEnableSelectionTranslate", "tlEnablePronunciation"]);
      selEnabled = stored.tlEnableSelectionTranslate !== undefined ? stored.tlEnableSelectionTranslate : true;
      pronounceEnabled = stored.tlEnablePronunciation !== undefined ? stored.tlEnablePronunciation : true;
    } catch (_) {
      selEnabled = true;
      pronounceEnabled = true;
    }
  }
  loadSelectionSetting();

  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "sync") return;
      if (changes.tlEnableSelectionTranslate) {
        selEnabled = changes.tlEnableSelectionTranslate.newValue;
        if (!selEnabled) hideSelectionBubble();
      }
      if (changes.tlEnablePronunciation) {
        pronounceEnabled = changes.tlEnablePronunciation.newValue;
      }
    });
  }

  // Speaks text out loud with clear, slightly slowed-down pronunciation,
  // auto-picking an Arabic or English voice based on the text's script.
  function speakText(text) {
    if (!text || !("speechSynthesis" in window)) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = looksArabic(text) ? "ar-SA" : "en-US";
      utter.rate = 0.88;
      utter.pitch = 1;
      const voices = window.speechSynthesis.getVoices();
      const match = voices.find((v) => v.lang && v.lang.toLowerCase().startsWith(utter.lang.slice(0, 2)));
      if (match) utter.voice = match;
      window.speechSynthesis.speak(utter);
    } catch (_) {
      /* speechSynthesis unsupported or blocked — fail silently */
    }
  }

  function looksArabic(text) {
    return /[\u0600-\u06FF]/.test(text);
  }

  function buildSelectionBubble() {
    if (selRoot) return selRoot;
    selRoot = document.createElement("div");
    selRoot.id = "tl-sel-root";
    selRoot.innerHTML = `
      <div class="tl-sel-card">
        <div class="tl-sel-row">
          <div class="tl-sel-col">
            <div class="tl-sel-original" data-el="selOriginal"></div>
            <div class="tl-sel-text" data-el="selBody">…</div>
          </div>
          <div class="tl-sel-actions">
            <button class="tl-sel-icon-btn" data-action="sel-speak" title="نطق الكلمة بشكل واضح">🔊</button>
            <button class="tl-sel-icon-btn" data-action="sel-copy" title="نسخ الترجمة">⧉</button>
            <button class="tl-sel-icon-btn" data-action="sel-close" title="إغلاق">✕</button>
          </div>
        </div>
      </div>`;
    document.documentElement.appendChild(selRoot);

    selRoot.addEventListener("mousedown", (e) => e.stopPropagation());
    selRoot.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-action]");
      if (!btn) return;
      const action = btn.getAttribute("data-action");
      if (action === "sel-close") hideSelectionBubble();
      else if (action === "sel-speak") {
        speakText(selRoot.dataset.originalText || "");
      } else if (action === "sel-copy") {
        const body = selRoot.querySelector('[data-el="selBody"]');
        const text = body ? body.textContent : "";
        if (text) {
          copyTextToClipboard(text).then((ok) => {
            if (ok) showToast("تم نسخ الترجمة");
          });
        }
      }
    });

    return selRoot;
  }

  function hideSelectionBubble() {
    if (selRoot) selRoot.style.display = "none";
    selLastText = "";
  }

  function positionSelectionBubble(rect) {
    if (!selRoot) return;
    const card = selRoot.querySelector(".tl-sel-card");
    if (!card) return;
    selRoot.style.display = "block";
    // Measure after display so offsetWidth/Height are accurate.
    const cardWidth = card.offsetWidth || 220;
    const cardHeight = card.offsetHeight || 60;

    let left = rect.left + rect.width / 2 - cardWidth / 2;
    let top = rect.bottom + 10;

    const margin = 8;
    left = Math.min(Math.max(left, margin), window.innerWidth - cardWidth - margin);
    if (top + cardHeight > window.innerHeight - margin) {
      top = rect.top - cardHeight - 10;
    }
    top = Math.max(top, margin);

    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
  }

  async function runSelectionTranslation(text, rect) {
    const root = buildSelectionBubble();
    const card = root.querySelector(".tl-sel-card");
    const body = root.querySelector('[data-el="selBody"]');
    const originalEl = root.querySelector('[data-el="selOriginal"]');
    const speakBtn = root.querySelector('[data-action="sel-speak"]');

    root.dataset.originalText = text;
    if (originalEl) originalEl.textContent = text.length > 80 ? `${text.slice(0, 80)}…` : text;
    if (speakBtn) speakBtn.style.display = pronounceEnabled ? "flex" : "none";

    body.innerHTML = `<span class="tl-sel-loading">جاري الترجمة...</span>`;
    card.style.animation = "none";
    positionSelectionBubble(rect);
    void card.offsetWidth;
    card.style.animation = "";

    const target = looksArabic(text) ? "en" : "ar";
    const requestId = ++selActiveRequestId;

    try {
      const response = await safeSendMessage({
        type: "TL_TRANSLATE",
        payload: { text, source: "auto", target }
      });
      if (requestId !== selActiveRequestId) return; // stale / superseded
      if (!response || !response.ok) {
        throw new Error((response && response.error) || "فشلت الترجمة.");
      }
      body.textContent = response.translatedText;
      positionSelectionBubble(rect);
    } catch (err) {
      if (requestId !== selActiveRequestId) return;
      body.innerHTML = `<span class="tl-sel-error">${escapeHtml(err.message || "فشلت الترجمة.")}</span>`;
      positionSelectionBubble(rect);
    }
  }

  function handleSelectionChange() {
    if (!selEnabled) return;
    clearTimeout(selDebounceTimer);
    selDebounceTimer = setTimeout(() => {
      const selection = window.getSelection();
      const text = selection ? selection.toString().trim() : "";

      if (!text || text.length < SEL_MIN_LEN || text.length > SEL_MAX_LEN) {
        hideSelectionBubble();
        return;
      }
      // Ignore selections that happen inside our own UI (quick box / bubble).
      const anchorNode = selection.anchorNode;
      if (
        anchorNode &&
        ((qbRoot && qbRoot.contains(anchorNode)) || (selRoot && selRoot.contains(anchorNode)))
      ) {
        return;
      }
      if (text === selLastText && selRoot && selRoot.style.display === "block") return;
      selLastText = text;

      let rect;
      try {
        rect = selection.getRangeAt(0).getBoundingClientRect();
      } catch (_) {
        hideSelectionBubble();
        return;
      }
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        hideSelectionBubble();
        return;
      }

      runSelectionTranslation(text, rect);
    }, SEL_DEBOUNCE_MS);
  }

  document.addEventListener("selectionchange", handleSelectionChange);

  // Clicking elsewhere with no active selection closes the bubble.
  document.addEventListener("mousedown", (e) => {
    if (selRoot && !selRoot.contains(e.target)) {
      const selection = window.getSelection();
      if (!selection || !selection.toString().trim()) hideSelectionBubble();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") hideSelectionBubble();
  });

  document.addEventListener("scroll", () => hideSelectionBubble(), { passive: true });

  /* ===========================================================
     YOUTUBE LIVE CAPTION TRANSLATION
     While a YouTube video plays with CC captions turned on, this
     reads the caption text as it changes and shows its translation
     in an overlay above the video — no copying or pausing needed.
     =========================================================== */

  const isYoutube = /(^|\.)youtube\.com$/i.test(location.hostname);

  if (isYoutube) {
    const YT_POLL_MS = 400;
    const YT_DEFAULTS = { color: "#ffffff", fontSize: 19, maxWords: 5 }; // maxWords = words shown per chunk
    const YT_SWATCHES = ["#ffffff", "#ffe27a", "#9db4ff", "#6be08a", "#ff9a9a"];
    const YT_FADE_MS = 380; // must match the CSS opacity transition duration
    const YT_MS_PER_WORD = 420; // pacing: roughly how long an average word takes to read/say
    const YT_MIN_VISIBLE_MS = 1400; // never flash a chunk faster than this
    const YT_MAX_VISIBLE_MS = 3600; // never hold a chunk on screen longer than this

    const ytCache = new Map(); // "target::text" -> translated line
    let ytEnabled = true;
    let ytSettings = { ...YT_DEFAULTS };
    let ytLastCaption = "";
    let ytActiveRequestId = 0;
    let ytToggleBtn = null;
    let ytOverlay = null;
    let ytSettingsPanel = null;
    let ytSettingsOpen = false;
    let ytChunkTimer = null;
    let ytCycleState = null;
    let ytVideoEl = null;
    let ytPaused = false;

    async function loadYoutubeSetting() {
      try {
        const stored = await chrome.storage.sync.get([
          "tlEnableYoutubeTranslate",
          "tlYtColor",
          "tlYtFontSize",
          "tlYtMaxWords"
        ]);
        ytEnabled = stored.tlEnableYoutubeTranslate !== undefined ? stored.tlEnableYoutubeTranslate : true;
        ytSettings = {
          color: stored.tlYtColor || YT_DEFAULTS.color,
          fontSize: stored.tlYtFontSize || YT_DEFAULTS.fontSize,
          maxWords: stored.tlYtMaxWords !== undefined ? stored.tlYtMaxWords : YT_DEFAULTS.maxWords
        };
      } catch (_) {
        ytEnabled = true;
        ytSettings = { ...YT_DEFAULTS };
      }
      updateYtToggleUI();
      applyYtVisualSettings();
    }
    loadYoutubeSetting();

    if (chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== "sync") return;
        if (changes.tlEnableYoutubeTranslate) {
          ytEnabled = changes.tlEnableYoutubeTranslate.newValue;
          updateYtToggleUI();
          if (!ytEnabled) hideYtOverlay();
        }
        if (changes.tlYtColor) ytSettings.color = changes.tlYtColor.newValue || YT_DEFAULTS.color;
        if (changes.tlYtFontSize) ytSettings.fontSize = changes.tlYtFontSize.newValue || YT_DEFAULTS.fontSize;
        if (changes.tlYtMaxWords !== undefined && changes.tlYtMaxWords)
          ytSettings.maxWords = changes.tlYtMaxWords.newValue;
        if (changes.tlYtColor || changes.tlYtFontSize || changes.tlYtMaxWords) applyYtVisualSettings();
      });
    }

    function applyYtVisualSettings() {
      if (!ytOverlay) return;
      ytOverlay.style.setProperty("--tl-yt-color", ytSettings.color);
      ytOverlay.style.setProperty("--tl-yt-size", ytSettings.fontSize + "px");
    }

    function chunkWords(text) {
      const size = Math.max(1, Number(ytSettings.maxWords) || 3);
      const words = text.split(/\s+/).filter(Boolean);
      const chunks = [];
      for (let i = 0; i < words.length; i += size) {
        chunks.push(words.slice(i, i + size).join(" "));
      }
      return chunks.length ? chunks : [text];
    }

    function buildYtToggle() {
      if (ytToggleBtn) return ytToggleBtn;
      const wrap = document.createElement("div");
      wrap.id = "tl-yt-toggle";
      wrap.innerHTML = `
        <button type="button" data-action="yt-toggle" title="تشغيل/إيقاف ترجمة الترجمة المصاحبة فوق الفيديو — منفصلة تمامًا عن ترجمة يوتيوب الأصلية">
          <span class="tl-yt-dot"></span>
          <span data-el="ytLabel">ترجمة الفيديو فورًا</span>
        </button>
        <button type="button" class="tl-yt-gear-btn" data-action="yt-settings" title="إعدادات الترجمة (اللون، الحجم، عدد الكلمات)">⚙️</button>`;
      document.documentElement.appendChild(wrap);

      wrap.querySelector('[data-action="yt-toggle"]').addEventListener("click", async () => {
        ytEnabled = !ytEnabled;
        await chrome.storage.sync.set({ tlEnableYoutubeTranslate: ytEnabled });
        updateYtToggleUI();
        if (!ytEnabled) hideYtOverlay();
      });

      wrap.querySelector('[data-action="yt-settings"]').addEventListener("click", (e) => {
        e.stopPropagation();
        toggleYtSettingsPanel();
      });

      ytToggleBtn = wrap;
      return wrap;
    }

    function updateYtToggleUI() {
      if (!ytToggleBtn) return;
      const btn = ytToggleBtn.querySelector('[data-action="yt-toggle"]');
      if (btn) btn.classList.toggle("tl-yt-on", Boolean(ytEnabled));
    }

    function buildYtSettingsPanel() {
      if (ytSettingsPanel) return ytSettingsPanel;
      const panel = document.createElement("div");
      panel.id = "tl-yt-settings";
      panel.innerHTML = `
        <div class="tl-yt-settings-card">
          <div class="tl-yt-settings-title">إعدادات الترجمة المنفصلة</div>

          <div class="tl-yt-settings-row">
            <label>لون الترجمة</label>
            <input type="color" data-el="ytColorInput" value="${ytSettings.color}" />
            <div class="tl-yt-settings-swatches" data-el="ytSwatches">
              ${YT_SWATCHES.map((c) => `<button type="button" class="tl-yt-swatch" data-color="${c}" style="background:${c}"></button>`).join("")}
            </div>
          </div>

          <div class="tl-yt-settings-row">
            <label><span>حجم الخط</span><span data-el="ytSizeVal">${ytSettings.fontSize}px</span></label>
            <input type="range" min="12" max="36" step="1" data-el="ytSizeInput" value="${ytSettings.fontSize}" />
          </div>

          <div class="tl-yt-settings-row">
            <label><span>عدد الكلمات في كل دفعة</span><span data-el="ytWordsVal">${ytSettings.maxWords}</span></label>
            <input type="range" min="1" max="10" step="1" data-el="ytWordsInput" value="${ytSettings.maxWords}" />
          </div>
        </div>`;
      document.documentElement.appendChild(panel);

      const colorInput = panel.querySelector('[data-el="ytColorInput"]');
      const sizeInput = panel.querySelector('[data-el="ytSizeInput"]');
      const sizeVal = panel.querySelector('[data-el="ytSizeVal"]');
      const wordsInput = panel.querySelector('[data-el="ytWordsInput"]');
      const wordsVal = panel.querySelector('[data-el="ytWordsVal"]');

      colorInput.addEventListener("input", async () => {
        ytSettings.color = colorInput.value;
        applyYtVisualSettings();
        await chrome.storage.sync.set({ tlYtColor: ytSettings.color });
      });

      panel.querySelectorAll(".tl-yt-swatch").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const c = btn.getAttribute("data-color");
          ytSettings.color = c;
          colorInput.value = c;
          applyYtVisualSettings();
          await chrome.storage.sync.set({ tlYtColor: c });
        });
      });

      sizeInput.addEventListener("input", async () => {
        ytSettings.fontSize = Number(sizeInput.value);
        sizeVal.textContent = ytSettings.fontSize + "px";
        applyYtVisualSettings();
        await chrome.storage.sync.set({ tlYtFontSize: ytSettings.fontSize });
      });

      wordsInput.addEventListener("input", async () => {
        ytSettings.maxWords = Number(wordsInput.value) || 1;
        wordsVal.textContent = ytSettings.maxWords;
        await chrome.storage.sync.set({ tlYtMaxWords: ytSettings.maxWords });
      });

      document.addEventListener("click", (e) => {
        if (!ytSettingsOpen) return;
        if (panel.contains(e.target) || (ytToggleBtn && ytToggleBtn.contains(e.target))) return;
        closeYtSettingsPanel();
      });

      ytSettingsPanel = panel;
      return panel;
    }

    function toggleYtSettingsPanel() {
      if (ytSettingsOpen) {
        closeYtSettingsPanel();
      } else {
        buildYtSettingsPanel().classList.add("tl-yt-settings-open");
        ytSettingsOpen = true;
      }
    }

    function closeYtSettingsPanel() {
      if (ytSettingsPanel) ytSettingsPanel.classList.remove("tl-yt-settings-open");
      ytSettingsOpen = false;
    }

    function getPlayerContainer() {
      return document.querySelector("#movie_player") || document.body;
    }

    function buildYtOverlay() {
      if (ytOverlay && document.documentElement.contains(ytOverlay)) return ytOverlay;
      ytOverlay = document.createElement("div");
      ytOverlay.id = "tl-yt-overlay";
      ytOverlay.innerHTML = `<span class="tl-yt-line" data-el="ytLine"></span>`;
      const container = getPlayerContainer();
      if (getComputedStyle(container).position === "static") {
        container.style.position = "relative";
      }
      container.appendChild(ytOverlay);
      applyYtVisualSettings();
      return ytOverlay;
    }

    function stopChunkCycle() {
      if (ytChunkTimer) {
        clearTimeout(ytChunkTimer);
        ytChunkTimer = null;
      }
      ytCycleState = null;
    }

    function visibleDurationFor(chunkText) {
      const wordCount = chunkText.split(/\s+/).filter(Boolean).length || 1;
      const raw = wordCount * YT_MS_PER_WORD;
      return Math.min(YT_MAX_VISIBLE_MS, Math.max(YT_MIN_VISIBLE_MS, raw));
    }

    // Shows chunks[index] and arms the timer that will advance to the next
    // one — unless the video is currently paused, in which case the state
    // is just recorded so resumeChunkCycle() can pick it up later.
    function showChunk(chunks, lineEl, overlay, index) {
      if (index >= chunks.length) return;
      const current = chunks[index];

      lineEl.textContent = current;
      overlay.style.display = "block";
      // Force a reflow so the fade-in transition actually plays.
      void overlay.offsetWidth;
      overlay.classList.remove("tl-yt-fade-out");

      armTimer(chunks, lineEl, overlay, index, "visible", visibleDurationFor(current));
    }

    function armTimer(chunks, lineEl, overlay, index, phase, durationMs) {
      ytCycleState = { chunks, lineEl, overlay, index, phase, remainingMs: durationMs, startedAt: Date.now() };
      if (ytPaused) return; // frozen on screen until the video resumes

      ytChunkTimer = setTimeout(() => {
        if (phase === "visible") {
          overlay.classList.add("tl-yt-fade-out");
          armTimer(chunks, lineEl, overlay, index, "fade", YT_FADE_MS);
        } else {
          const next = index + 1;
          if (next < chunks.length) {
            showChunk(chunks, lineEl, overlay, next);
          } else {
            overlay.style.display = "none";
            ytCycleState = null;
          }
        }
      }, durationMs);
    }

    function pauseChunkCycle() {
      if (!ytChunkTimer || !ytCycleState) return;
      clearTimeout(ytChunkTimer);
      ytChunkTimer = null;
      const elapsed = Date.now() - ytCycleState.startedAt;
      ytCycleState.remainingMs = Math.max(30, ytCycleState.remainingMs - elapsed);
    }

    function resumeChunkCycle() {
      if (!ytCycleState || ytChunkTimer) return;
      const { chunks, lineEl, overlay, index, phase, remainingMs } = ytCycleState;
      armTimer(chunks, lineEl, overlay, index, phase, remainingMs);
    }

    function playChunkCycle(chunks, lineEl, overlay) {
      stopChunkCycle();
      showChunk(chunks, lineEl, overlay, 0);
    }

    function getYtVideoEl() {
      return document.querySelector("video.html5-main-video") || document.querySelector("#movie_player video");
    }

    function onYtVideoPause() {
      ytPaused = true;
      pauseChunkCycle();
    }

    function onYtVideoPlay() {
      ytPaused = false;
      resumeChunkCycle();
    }

    function syncYtVideoListeners() {
      const video = getYtVideoEl();
      if (!video || video === ytVideoEl) return;
      if (ytVideoEl) {
        ytVideoEl.removeEventListener("pause", onYtVideoPause);
        ytVideoEl.removeEventListener("play", onYtVideoPlay);
        ytVideoEl.removeEventListener("playing", onYtVideoPlay);
        ytVideoEl.removeEventListener("waiting", onYtVideoPause);
      }
      ytVideoEl = video;
      video.addEventListener("pause", onYtVideoPause);
      video.addEventListener("play", onYtVideoPlay);
      video.addEventListener("playing", onYtVideoPlay);
      // Buffering: freeze the overlay too so it doesn't outrun the stalled audio.
      video.addEventListener("waiting", onYtVideoPause);
      ytPaused = video.paused;
    }

    function hideYtOverlay() {
      stopChunkCycle();
      if (ytOverlay) {
        ytOverlay.classList.remove("tl-yt-fade-out");
        ytOverlay.style.display = "none";
      }
      ytLastCaption = "";
    }

    function readCurrentCaptionText() {
      const nodes = document.querySelectorAll(".ytp-caption-segment");
      if (!nodes.length) return "";
      return Array.from(nodes)
        .map((n) => n.textContent.trim())
        .filter(Boolean)
        .join(" ");
    }

    async function translateCaptionLine(text) {
      const target = looksArabic(text) ? "en" : "ar";
      const cacheKey = target + "::" + text;
      if (ytCache.has(cacheKey)) return { text: ytCache.get(cacheKey), target };
      const response = await safeSendMessage({
        type: "TL_TRANSLATE",
        payload: { text, source: "auto", target }
      });
      if (!response || !response.ok) {
        throw new Error((response && response.error) || "فشلت الترجمة.");
      }
      ytCache.set(cacheKey, response.translatedText);
      // Keep the cache from growing without bound on very long videos.
      if (ytCache.size > 300) {
        const firstKey = ytCache.keys().next().value;
        ytCache.delete(firstKey);
      }
      return { text: response.translatedText, target };
    }

    async function ytPollTick() {
      // Re-create the toggle button if YouTube's SPA navigation removed it.
      if (!document.documentElement.contains(ytToggleBtn)) {
        ytToggleBtn = null;
        buildYtToggle();
        updateYtToggleUI();
      }

      const onWatchPage = /^\/watch/.test(location.pathname);
      if (!onWatchPage || !ytEnabled) {
        hideYtOverlay();
        return;
      }

      syncYtVideoListeners();

      const caption = readCurrentCaptionText();
      if (!caption) {
        hideYtOverlay();
        return;
      }
      if (caption === ytLastCaption) return; // unchanged since last tick
      ytLastCaption = caption;

      const requestId = ++ytActiveRequestId;
      try {
        const { text: translated } = await translateCaptionLine(caption);
        if (requestId !== ytActiveRequestId) return; // a newer line came in
        const overlay = buildYtOverlay();
        const lineEl = overlay.querySelector('[data-el="ytLine"]');
        if (!lineEl) return;
        const chunks = chunkWords(translated);
        playChunkCycle(chunks, lineEl, overlay);
      } catch (_) {
        // Silently skip a failed line rather than spamming the overlay.
      }
    }

    setInterval(ytPollTick, YT_POLL_MS);
    buildYtToggle();
  }

  /* ===========================================================
     FLOATING QUICK-TRANSLATE BOX (Alt+Q)
     =========================================================== */

  const QB_DEBOUNCE_MS = 450;
  let qbRoot = null;
  let qbDirection = "ar-en"; // "ar-en" or "en-ar"
  let qbDebounceTimer = null;
  let qbActiveRequestId = 0;
  let qbIsOpen = false;
  let qbQuickCopyAndClose = null; // set once buildQuickBox() defines it
  let qbQuickClear = null; // set once buildQuickBox() defines it
  let qbQuickSwap = null; // set once buildQuickBox() defines it

  function toggleQuickBox() {
    if (qbIsOpen) {
      closeQuickBox();
    } else {
      openQuickBox();
    }
  }
  window.__transLensToggleQuickBox = toggleQuickBox;

  function buildQuickBox() {
    if (qbRoot) return qbRoot;

    qbRoot = document.createElement("div");
    qbRoot.id = "tl-box-root";
    qbRoot.style.display = "none";

    qbRoot.innerHTML = `
      <div class="tl-box-card">
        <div class="tl-box-header">
          <span class="tl-box-title">Smart Browser Translation</span>
          <button class="tl-icon-btn" data-action="close" title="إغلاق (Esc)">✕</button>
        </div>

        <div class="tl-box-lang-bar">
          <span class="tl-lang-pill" data-el="sourceLabel">Arabic</span>
          <button class="tl-icon-btn" data-action="swap" title="تبديل اللغات (Tab)">⇄</button>
          <span class="tl-lang-pill" data-el="targetLabel">English</span>
        </div>

        <div class="tl-box-body">
          <textarea class="tl-box-textarea" data-el="sourceText" dir="rtl"
            placeholder="اكتب نصًا بالعربية للترجمة..." spellcheck="false"></textarea>

          <textarea class="tl-box-textarea tl-box-output" data-el="targetText" dir="ltr"
            placeholder="Translation will appear here..." spellcheck="false" readonly></textarea>

          <div class="tl-box-row">
            <span class="tl-status-message" data-el="status"></span>
            <div class="tl-actions">
              <button class="tl-btn" data-action="paste">Paste</button>
              <button class="tl-btn" data-action="clear">Clear</button>
              <button class="tl-btn" data-action="copy">Copy</button>
            </div>
          </div>
          <div class="tl-box-hint">
            <kbd>Ctrl+C</kbd> نسخ الترجمة وإغلاق الصندوق &nbsp;•&nbsp;
            <kbd>Ctrl</kbd> مسح النص &nbsp;•&nbsp;
            <kbd>Tab</kbd> تبديل اللغة &nbsp;•&nbsp;
            <kbd>Esc</kbd> إغلاق الصندوق
          </div>
        </div>
      </div>`;

    document.documentElement.appendChild(qbRoot);

    const els = {
      sourceText: qbRoot.querySelector('[data-el="sourceText"]'),
      targetText: qbRoot.querySelector('[data-el="targetText"]'),
      sourceLabel: qbRoot.querySelector('[data-el="sourceLabel"]'),
      targetLabel: qbRoot.querySelector('[data-el="targetLabel"]'),
      status: qbRoot.querySelector('[data-el="status"]')
    };

    function applyDirectionToUI() {
      const isArToEn = qbDirection === "ar-en";
      els.sourceLabel.textContent = isArToEn ? "Arabic" : "English";
      els.targetLabel.textContent = isArToEn ? "English" : "Arabic";
      els.sourceText.dir = isArToEn ? "rtl" : "ltr";
      els.targetText.dir = isArToEn ? "ltr" : "rtl";
      els.sourceText.placeholder = isArToEn ? "اكتب نصًا بالعربية للترجمة..." : "Type English text to translate...";
      els.targetText.placeholder = isArToEn ? "Translation will appear here..." : "ستظهر الترجمة هنا...";
    }

    function setStatus(message, isError) {
      els.status.textContent = message || "";
      els.status.classList.toggle("tl-error", Boolean(isError));
    }

    function getLangCodes() {
      return qbDirection === "ar-en" ? { source: "ar", target: "en" } : { source: "en", target: "ar" };
    }

    function onSourceInput() {
      clearTimeout(qbDebounceTimer);
      const value = els.sourceText.value.trim();
      if (!value) {
        els.targetText.value = "";
        setStatus("");
        return;
      }
      setStatus("جاري الترجمة...");
      qbDebounceTimer = setTimeout(runQbTranslation, QB_DEBOUNCE_MS);
    }

    async function runQbTranslation() {
      const text = els.sourceText.value.trim();
      if (!text) {
        els.targetText.value = "";
        setStatus("");
        return;
      }

      const { source, target } = getLangCodes();
      const requestId = ++qbActiveRequestId;

      try {
        const response = await safeSendMessage({
          type: "TL_TRANSLATE",
          payload: { text, source, target }
        });

        if (requestId !== qbActiveRequestId) return; // stale response

        if (!response || !response.ok) {
          throw new Error((response && response.error) || "فشلت الترجمة.");
        }

        els.targetText.value = response.translatedText;
        setStatus("");
      } catch (err) {
        if (requestId !== qbActiveRequestId) return;
        console.error("[TransLens] quick box error:", err);
        setStatus(err.message || "فشلت الترجمة.", true);
      }
    }

    function onSwap() {
      qbDirection = qbDirection === "ar-en" ? "en-ar" : "ar-en";
      const oldSource = els.sourceText.value;
      const oldTarget = els.targetText.value;
      els.sourceText.value = oldTarget;
      els.targetText.value = oldSource;
      applyDirectionToUI();

      if (els.sourceText.value.trim()) {
        setStatus("جاري الترجمة...");
        clearTimeout(qbDebounceTimer);
        qbDebounceTimer = setTimeout(runQbTranslation, QB_DEBOUNCE_MS);
      }
      els.sourceText.focus();
    }

    // Ctrl+Ctrl (Control tapped twice quickly) calls this to flip the
    // translation direction and show a small confirmation toast.
    function quickSwap() {
      onSwap();
      const isArToEn = qbDirection === "ar-en";
      showToast(isArToEn ? "تم التحويل: عربي ← إنجليزي" : "تم التحويل: إنجليزي ← عربي");
    }
    qbQuickSwap = quickSwap;

    function onClear() {
      els.sourceText.value = "";
      els.targetText.value = "";
      setStatus("");
      els.sourceText.focus();
    }

    function quickClear() {
      onClear();
      showToast("تم المسح");
    }
    qbQuickClear = quickClear;

    async function onCopy(btn) {
      const text = els.targetText.value;
      if (!text) return;
      const ok = await copyTextToClipboard(text);
      if (ok) {
        flashButton(btn, "✅ Copied");
        showToast("تم نسخ الترجمة");
      } else {
        setStatus("تعذر النسخ.", true);
      }
    }

    // Ctrl+C / Cmd+C anywhere in the box instantly copies the
    // translated text and closes the box — no need to reach for
    // the mouse and click "Copy" manually.
    async function quickCopyAndClose() {
      const text = els.targetText.value.trim();
      if (!text) return false;
      const ok = await copyTextToClipboard(text);
      if (ok) {
        showToast("تم نسخ الترجمة");
        closeQuickBox();
        return true;
      }
      setStatus("تعذر النسخ.", true);
      return false;
    }
    qbQuickCopyAndClose = quickCopyAndClose;

    async function onPaste() {
      try {
        const text = await navigator.clipboard.readText();
        if (!text) return;
        els.sourceText.value = text;
        onSourceInput();
        clearTimeout(qbDebounceTimer);
        runQbTranslation();
      } catch (_) {
        setStatus("تم رفض الوصول للحافظة من المتصفح.", true);
      }
    }

    qbRoot.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-action]");
      if (!btn) return;
      const action = btn.getAttribute("data-action");
      if (action === "close") closeQuickBox();
      else if (action === "swap") onSwap();
      else if (action === "clear") onClear();
      else if (action === "copy") onCopy(btn);
      else if (action === "paste") onPaste();
    });

    els.sourceText.addEventListener("input", onSourceInput);
    els.sourceText.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        clearTimeout(qbDebounceTimer);
        runQbTranslation();
      }
      if (e.key === "Escape") closeQuickBox();
    });

    applyDirectionToUI();
    return qbRoot;
  }

  function openQuickBox() {
    const root = buildQuickBox();
    const card = root.querySelector(".tl-box-card");
    const statusEl = root.querySelector('[data-el="status"]');
    if (statusEl) {
      statusEl.textContent = "";
      statusEl.classList.remove("tl-error");
    }
    root.style.display = "block";
    if (card) {
      // Restart the slide-up animation cleanly instead of letting a
      // half-finished one carry over from a previous open/close.
      card.style.animation = "none";
      void card.offsetWidth;
      card.style.animation = "";
    }
    qbIsOpen = true;
    if (window.__transLensArmCopyShortcut) window.__transLensArmCopyShortcut();
    const sourceText = root.querySelector('[data-el="sourceText"]');
    focusQuickBoxInput(sourceText);
  }

  // Aggressively grab keyboard focus for the quick box's input the
  // instant it opens, so the user can start typing immediately with
  // no need to click into it first.
  //
  // A single focus() call right after `display: block` is often too
  // early (the element hasn't finished laying out yet on some pages)
  // or gets silently stolen back by the host page's own scripts a
  // moment later. To make this reliable everywhere we:
  //   1. Try focusing on the next two animation frames (covers the
  //      "layout not ready yet" case).
  //   2. Re-assert focus a few more times over ~300ms (covers pages
  //      that grab focus back asynchronously right after we open).
  function focusQuickBoxInput(inputEl) {
    if (!inputEl) return;

    const tryFocus = () => {
      if (!qbIsOpen) return; // box was closed again before we got to it
      if (document.activeElement !== inputEl) {
        inputEl.focus({ preventScroll: true });
      }
    };

    tryFocus();
    requestAnimationFrame(() => {
      tryFocus();
      requestAnimationFrame(tryFocus);
    });

    // Re-check a handful of times shortly after, in case something on
    // the page yanks focus away right after we set it.
    [30, 80, 150, 300].forEach((delay) => setTimeout(tryFocus, delay));
  }

  function closeQuickBox() {
    if (!qbRoot) return;
    clearTimeout(qbDebounceTimer);
    qbRoot.style.display = "none";
    qbIsOpen = false;
    if (window.__transLensDisarmCopyShortcut) window.__transLensDisarmCopyShortcut();
    // Return keyboard focus to the page itself, now that our floating
    // box and its listeners are gone.
    if (document.activeElement && document.activeElement !== document.body) {
      document.activeElement.blur();
    }
    document.body && document.body.focus && document.body.focus();
  }

  document.addEventListener("keydown", (e) => {
    if (qbIsOpen && e.key === "Escape") closeQuickBox();
  });

  // Layout-independent Ctrl+C: uses KeyboardEvent.code ("KeyC", the
  // PHYSICAL key position) instead of KeyboardEvent.key (the character
  // the active keyboard layout produces), so it fires identically on
  // English, Arabic, or any other layout. See modules/shortcut-manager.js.
  let unregisterCopyShortcut = null;
  // Control tapped once (alone) clears the box's text. Layout-independent
  // (physical Control key only, see registerControlTaps in
  // modules/shortcut-manager.js) and can be turned off from the settings
  // panel.
  let unregisterControlTaps = null;
  // Tab (while the box is open) swaps the translation direction. Uses
  // KeyboardEvent.code ("Tab"), so it's layout-independent like the rest
  // of these shortcuts. Only armed while the quick box is open, so it
  // never interferes with normal Tab navigation on the page.
  let unregisterTabSwap = null;

  function armCopyShortcut() {
    disarmCopyShortcut();
    unregisterCopyShortcut = window.TransLensShortcuts.register({
      code: "KeyC",
      ctrlOrCmd: true,
      target: window,
      onTrigger: async () => {
        if (!qbIsOpen || !qbQuickCopyAndClose) return;
        await qbQuickCopyAndClose(); // copy -> toast -> close -> cleanup -> refocus
      }
    });
    unregisterControlTaps = window.TransLensShortcuts.registerControlTaps({
      target: window,
      onSingleTap: () => {
        if (!qbIsOpen || !qbQuickClear) return;
        if (!shortcutSettings.tlEnableCtrlClear) return;
        qbQuickClear();
      }
    });
    unregisterTabSwap = window.TransLensShortcuts.register({
      code: "Tab",
      ctrlOrCmd: false,
      target: window,
      onTrigger: () => {
        if (!qbIsOpen || !qbQuickSwap) return;
        if (!shortcutSettings.tlEnableTabSwap) return;
        qbQuickSwap();
      }
    });
  }

  function disarmCopyShortcut() {
    if (unregisterCopyShortcut) {
      unregisterCopyShortcut();
      unregisterCopyShortcut = null;
    }
    if (unregisterControlTaps) {
      unregisterControlTaps();
      unregisterControlTaps = null;
    }
    if (unregisterTabSwap) {
      unregisterTabSwap();
      unregisterTabSwap = null;
    }
  }

  window.__transLensArmCopyShortcut = armCopyShortcut;
  window.__transLensDisarmCopyShortcut = disarmCopyShortcut;
})();
