/* ===========================================================
   TransLens — background.js (Manifest V3 service worker)

   Responsibilities:
   1. Seed default settings on first install.
   2. "Alt+Q" -> toggles a small floating quick-translate text box.
   3. "Ctrl+Shift+T" -> opens the toolbar popup (wired declaratively
      via "_execute_action", needs no code here).
   4. Act as the single place that calls the translation API, since
      content scripts can't reliably reach third-party APIs from
      every page's restrictive CSP.
   =========================================================== */

"use strict";

console.log("%c[TransLens] background.js build 20260630-095414 loaded", "color:#5b8cff;font-weight:bold");

importScripts("modules/translation-module.js");

/* -----------------------------------------------------------
   Defaults
   ----------------------------------------------------------- */

const DEFAULTS = {
  // "google" mirrors translate.google.com (natural, idiomatic results)
  // and needs no API key. "mymemory" | "libretranslate" | "openai" |
  // "gemini" are also supported, configurable from the popup settings.
  provider: "google",
  apiEndpoint: "https://libretranslate.com/translate",
  apiKey: "",
  targetLang: "ar",
  // Keyboard shortcut toggles for the floating quick-translate box:
  // Ctrl (tapped alone) clears its text; Tab (while the box is open)
  // swaps its translation direction. Either can be disabled
  // independently from the settings panel.
  tlEnableCtrlClear: true,
  tlEnableTabSwap: true,
  // Auto-translates selected text on any page in a small floating bubble.
  tlEnableSelectionTranslate: true,
  // Shows a "speak the selected word" button in that bubble.
  tlEnablePronunciation: true,
  // Live-translates YouTube's CC captions in an overlay above the video.
  tlEnableYoutubeTranslate: true
};

chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === "install") {
    const existing = await chrome.storage.sync.get(Object.keys(DEFAULTS));
    const toSet = {};
    for (const [k, v] of Object.entries(DEFAULTS)) {
      if (existing[k] === undefined) toSet[k] = v;
    }
    if (Object.keys(toSet).length > 0) {
      await chrome.storage.sync.set(toSet);
    }
  }
});

/* -----------------------------------------------------------
   Keyboard shortcuts
   ----------------------------------------------------------- */

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "toggle-quick-box") return;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) return;

  // Pages like chrome://, the Web Store, or local PDFs can't be scripted.
  if (!tab.url || !/^https?:\/\//i.test(tab.url)) {
    console.warn("[TransLens] Can't run on this page:", tab.url);
    return;
  }

  const messageType = "TL_TOGGLE_QUICK_BOX";

  try {
    const response = await chrome.tabs.sendMessage(tab.id, { type: messageType }).catch(() => null);

    if (!response) {
      // Content script isn't injected yet on this page — inject then send.
      await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ["content.css"] });
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["modules/shortcut-manager.js", "content.js"]
      });
      await chrome.tabs.sendMessage(tab.id, { type: messageType });
    }
  } catch (err) {
    console.error("[TransLens] Failed to dispatch command:", err);
  }
});

/* -----------------------------------------------------------
   Message router (content.js / popup.js <-> background.js)
   ----------------------------------------------------------- */

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return;

  switch (message.type) {
    // Shared translation entry point, used by:
    //  - content.js (floating quick-translate box)
    //  - popup.js (main popup translator)
    case "TL_TRANSLATE": {
      handleTranslateRequest(message.payload)
        .then((result) => sendResponse({ ok: true, ...result }))
        .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
      return true; // async response
    }

    default:
      return undefined;
  }
});
