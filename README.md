[![Ko-fi](https://img.shields.io/badge/Ko--fi-Support%20Me-FF5E5B?style=for-the-badge&logo=ko-fi&logoColor=white)](https://ko-fi.com/zaazu)

# Gemini Remember Model

A lightweight userscript for **Tampermonkey** and **Violentmonkey** that remembers your last selected model and thinking level on `gemini.google.com` and automatically restores them across chats.

## Features

- **Remembers model & thinking level:** Saves both the model you select and its thinking level (when available for that model) using userscript storage.
- **Resilient to model updates:** Nothing is hardcoded to specific model names or IDs, so new models and thinking levels work automatically as soon as Google adds them. It matches by Gemini's internal mode ID first and falls back to menu labels if IDs change, and safely leaves the picker alone if a saved model is ever removed.
- **Works across all chats:** Automatically restores your preference on new chats, existing chats, and Gems (`/`, `/app`, `/gem`, including multi-account `/u/<n>` URLs).
- **Invisible switching:** Hides the model picker overlay while restoring your selection so menus don't flash on screen.
- **Handles late chat loads:** Briefly watches the model switcher after navigating so late-hydrating chats don't override your preference, and immediately steps aside if you click the picker yourself.
- **Safe fallbacks:** Ignores locked/upsell models and caps retries per navigation to prevent loops if a chat or Gem doesn't support your saved model.
- **Quick reset:** Includes a **Clear remembered model & thinking level** command in the Tampermonkey / Violentmonkey extension menu.

## Installation

1. Install [Tampermonkey](https://www.tampermonkey.net/) or [Violentmonkey](https://violentmonkey.github.io/) in your browser.
2. Install **Gemini Remember Model** from either source:
   - [**Install from Greasy Fork**](https://greasyfork.org/en/scripts/614045-gemini-remember-model) (recommended for automatic updates)
   - [**Install directly from GitHub (`gemini-remember-model.user.js`)**](https://github.com/Zaazu/Gemini-Remember-Model/releases/latest/download/gemini-remember-model.user.js)
3. Open [gemini.google.com](https://gemini.google.com/) and pick your preferred model (and thinking level). Your choice will be remembered and restored automatically across chats.

## Configuration

Optional settings live in the `CONFIG` object at the top of [`gemini-remember-model.user.js`](gemini-remember-model.user.js):

- `hideMenuDuringSwitch` (`true`): Set to `false` if you want to see the automated menu clicks.
- `debug` (`false`): Set to `true` to log script actions to the browser DevTools console.

## License

Licensed under the [MIT License](LICENSE).
