/* ===========================================================
   TransLens — popup.js
   Two responsibilities:
   1. Main translator UI (textarea source/target, swap, copy).
   2. Settings panel (keyboard-shortcut toggles), persisted in
      chrome.storage.sync. The translation engine itself always uses
      Google Translate (no key needed) and isn't user-configurable
      here anymore.
   =========================================================== */

"use strict";

console.log("%c[TransLens] popup.js build 20260630-095414 loaded", "color:#5b8cff;font-weight:bold");

const DEBOUNCE_MS = 450;
const DEFAULTS = {
  tlEnableCtrlClear: true,
  tlEnableTabSwap: true,
  tlEnableSelectionTranslate: true,
  tlEnablePronunciation: true,
  tlEnableYoutubeTranslate: true
};

let direction = "ar-en"; // "ar-en" or "en-ar", drives the main translator only
let debounceTimer = null;
let activeRequestId = 0;

const els = {};

document.addEventListener("DOMContentLoaded", async () => {
  cacheElements();
  const buildLabel = document.getElementById("buildLabel");
  if (buildLabel) {
    const manifest = chrome.runtime.getManifest();
    buildLabel.textContent = `الإصدار ${manifest.version}`;
  }
  wireMainTranslator();
  wireSettingsPanel();
  await loadSettingsIntoForm();
  applyDirectionToUI();
  els.sourceText.focus();
});

function cacheElements() {
  els.sourceText = document.getElementById("sourceText");
  els.targetText = document.getElementById("targetText");
  els.sourceLangLabel = document.getElementById("sourceLangLabel");
  els.targetLangLabel = document.getElementById("targetLangLabel");
  els.statusText = document.getElementById("statusText");
  els.charCount = document.getElementById("charCount");
  els.swapBtn = document.getElementById("swapBtn");
  els.clearBtn = document.getElementById("clearBtn");
  els.copyBtn = document.getElementById("copyBtn");

  els.settingsBtn = document.getElementById("settingsBtn");
  els.settingsPanel = document.getElementById("settingsPanel");
  els.saveSettingsBtn = document.getElementById("saveSettingsBtn");
  els.resetSettingsBtn = document.getElementById("resetSettingsBtn");
  els.saveStatus = document.getElementById("saveStatus");
  els.openShortcutsBtn = document.getElementById("openShortcutsBtn");
  els.toggleCtrlClear = document.getElementById("toggleCtrlClear");
  els.toggleCtrlCtrlSwap = document.getElementById("toggleCtrlCtrlSwap");
  els.toggleSelectionTranslate = document.getElementById("toggleSelectionTranslate");
  els.togglePronunciation = document.getElementById("togglePronunciation");
  els.toggleYoutubeTranslate = document.getElementById("toggleYoutubeTranslate");
}

/* -----------------------------------------------------------
   Main translator (textarea source/target)
   ----------------------------------------------------------- */

function wireMainTranslator() {
  els.sourceText.addEventListener("input", onSourceInput);
  els.sourceText.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      clearTimeout(debounceTimer);
      runTranslation();
    }
  });
  els.swapBtn.addEventListener("click", onSwap);
  els.clearBtn.addEventListener("click", onClear);
  els.copyBtn.addEventListener("click", onCopy);
}

function applyDirectionToUI() {
  const isArToEn = direction === "ar-en";
  els.sourceLangLabel.textContent = isArToEn ? "Arabic" : "English";
  els.targetLangLabel.textContent = isArToEn ? "English" : "Arabic";
  els.sourceText.dir = isArToEn ? "rtl" : "ltr";
  els.targetText.dir = isArToEn ? "ltr" : "rtl";
  els.sourceText.placeholder = isArToEn
    ? "اكتب نصًا بالعربية للترجمة..."
    : "Type English text to translate...";
  els.targetText.placeholder = isArToEn ? "Translation will appear here..." : "ستظهر الترجمة هنا...";
}

function setStatus(message, isError) {
  els.statusText.textContent = message || "";
  els.statusText.classList.toggle("status-error", Boolean(isError));
}

function getLangCodes() {
  return direction === "ar-en" ? { source: "ar", target: "en" } : { source: "en", target: "ar" };
}

function onSourceInput() {
  els.charCount.textContent = String(els.sourceText.value.length);
  clearTimeout(debounceTimer);
  const value = els.sourceText.value.trim();
  if (!value) {
    els.targetText.value = "";
    setStatus("");
    return;
  }
  setStatus("جاري الترجمة...");
  debounceTimer = setTimeout(runTranslation, DEBOUNCE_MS);
}

async function runTranslation() {
  const text = els.sourceText.value.trim();
  if (!text) {
    els.targetText.value = "";
    setStatus("");
    return;
  }

  const { source, target } = getLangCodes();
  const requestId = ++activeRequestId;

  try {
    const response = await chrome.runtime.sendMessage({
      type: "TL_TRANSLATE",
      payload: { text, source, target }
    });

    if (requestId !== activeRequestId) return; // stale response

    if (!response || !response.ok) {
      throw new Error((response && response.error) || "فشلت الترجمة.");
    }

    els.targetText.value = response.translatedText;
    setStatus("");
  } catch (err) {
    if (requestId !== activeRequestId) return;
    console.error("[TransLens] popup error:", err);
    setStatus(err.message || "فشلت الترجمة.", true);
  }
}

function onSwap() {
  direction = direction === "ar-en" ? "en-ar" : "ar-en";
  const oldSource = els.sourceText.value;
  const oldTarget = els.targetText.value;
  els.sourceText.value = oldTarget;
  els.targetText.value = oldSource;
  els.charCount.textContent = String(els.sourceText.value.length);
  applyDirectionToUI();

  if (els.sourceText.value.trim()) {
    setStatus("جاري الترجمة...");
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(runTranslation, DEBOUNCE_MS);
  }
  els.sourceText.focus();
}

function onClear() {
  els.sourceText.value = "";
  els.targetText.value = "";
  els.charCount.textContent = "0";
  setStatus("");
  els.sourceText.focus();
}

async function onCopy() {
  const text = els.targetText.value;
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    const original = els.copyBtn.textContent;
    els.copyBtn.textContent = "Copied!";
    els.copyBtn.disabled = true;
    setTimeout(() => {
      els.copyBtn.textContent = original;
      els.copyBtn.disabled = false;
    }, 1100);
  } catch (err) {
    setStatus("تعذر النسخ.", true);
  }
}

/* -----------------------------------------------------------
   Settings panel
   ----------------------------------------------------------- */

function wireSettingsPanel() {
  els.settingsBtn.addEventListener("click", () => {
    els.settingsPanel.classList.toggle("hidden");
  });

  els.saveSettingsBtn.addEventListener("click", saveSettings);
  els.resetSettingsBtn.addEventListener("click", resetSettings);
  els.openShortcutsBtn.addEventListener("click", () => {
    chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
  });
}

async function loadSettingsIntoForm() {
  const stored = await chrome.storage.sync.get([
    "tlEnableCtrlClear",
    "tlEnableTabSwap",
    "tlEnableCtrlCtrlSwap", // legacy key, pre-Tab-swap versions
    "tlEnableSelectionTranslate",
    "tlEnablePronunciation",
    "tlEnableYoutubeTranslate"
  ]);
  els.toggleCtrlClear.checked =
    stored.tlEnableCtrlClear !== undefined ? stored.tlEnableCtrlClear : DEFAULTS.tlEnableCtrlClear;
  els.toggleCtrlCtrlSwap.checked =
    stored.tlEnableTabSwap !== undefined
      ? stored.tlEnableTabSwap
      : stored.tlEnableCtrlCtrlSwap !== undefined
      ? stored.tlEnableCtrlCtrlSwap
      : DEFAULTS.tlEnableTabSwap;
  els.toggleSelectionTranslate.checked =
    stored.tlEnableSelectionTranslate !== undefined
      ? stored.tlEnableSelectionTranslate
      : DEFAULTS.tlEnableSelectionTranslate;
  els.togglePronunciation.checked =
    stored.tlEnablePronunciation !== undefined ? stored.tlEnablePronunciation : DEFAULTS.tlEnablePronunciation;
  els.toggleYoutubeTranslate.checked =
    stored.tlEnableYoutubeTranslate !== undefined
      ? stored.tlEnableYoutubeTranslate
      : DEFAULTS.tlEnableYoutubeTranslate;
}

async function saveSettings() {
  const toSave = {
    tlEnableCtrlClear: els.toggleCtrlClear.checked,
    tlEnableTabSwap: els.toggleCtrlCtrlSwap.checked,
    tlEnableSelectionTranslate: els.toggleSelectionTranslate.checked,
    tlEnablePronunciation: els.togglePronunciation.checked,
    tlEnableYoutubeTranslate: els.toggleYoutubeTranslate.checked
  };

  await chrome.storage.sync.set(toSave);
  els.saveStatus.textContent = "✅ تم الحفظ";
  setTimeout(() => (els.saveStatus.textContent = ""), 1800);
}

async function resetSettings() {
  await chrome.storage.sync.set({
    tlEnableCtrlClear: DEFAULTS.tlEnableCtrlClear,
    tlEnableTabSwap: DEFAULTS.tlEnableTabSwap,
    tlEnableSelectionTranslate: DEFAULTS.tlEnableSelectionTranslate,
    tlEnablePronunciation: DEFAULTS.tlEnablePronunciation,
    tlEnableYoutubeTranslate: DEFAULTS.tlEnableYoutubeTranslate
  });
  await loadSettingsIntoForm();
  els.saveStatus.textContent = "↺ تمت إعادة الإعدادات الافتراضية";
  setTimeout(() => (els.saveStatus.textContent = ""), 1800);
}
