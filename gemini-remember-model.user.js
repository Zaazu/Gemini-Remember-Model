// ==UserScript==
// @name         Gemini Remember Model
// @namespace    https://zaazu.dev/
// @author       Zaazu
// @homepageURL  https://github.com/Zaazu/Gemini-Remember-Model
// @supportURL   https://github.com/Zaazu/Gemini-Remember-Model/issues
// @icon         https://www.google.com/s2/favicons?sz=64&domain=gemini.google.com
// @version      1.1.0
// @description  Remembers the last selected model and thinking level on gemini.google.com and restores them across all chats.
// @match        https://gemini.google.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addStyle
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @run-at       document-idle
// @license      MIT
// ==/UserScript==

(function () {
  'use strict';

  const CONFIG = {
    storageKey: 'gemini_last_model_pref_v1',
    hideMenuDuringSwitch: true, // Set false to watch the automated clicks
    initialSettleMs: 180,       // Wait briefly after navigation for Angular hydration
    navigationGuardMs: 3500,    // Watch picker briefly after route change for late chat-history loads
    maxAttemptsPerRoute: 2,     // Prevents loops if a chat/Gem does not support the saved model
    debug: false,               // Set true to log actions to DevTools console
  };

  const HIDE_CLASS = 'tm-gemini-hide-mode-overlay';

  GM_addStyle(`
    html.${HIDE_CLASS} .cdk-overlay-pane,
    html.${HIDE_CLASS} .cdk-overlay-popover,
    html.${HIDE_CLASS} .cdk-overlay-backdrop {
      opacity: 0 !important;
      transition: none !important;
      animation: none !important;
    }
  `);

  let isRestoring = false;
  let navToken = 0;
  let routeAttempts = 0;
  let pendingSyncTimer = null;
  let lastPath = location.pathname;

  // Short-lived post-navigation guard state
  let guardObserver = null;
  let guardExpiryTimer = null;
  let guardDebounceTimer = null;

  const log = (...args) => {
    if (CONFIG.debug) console.log('[Gemini Remember Model]', ...args);
  };

  const cleanText = (str) => (str || '').replace(/\s+/g, ' ').trim();
  const normalize = (str) => cleanText(str).toLowerCase();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function loadState() {
    try {
      const val = GM_getValue(CONFIG.storageKey, null);
      return val && typeof val === 'object' ? val : null;
    } catch {
      return null;
    }
  }

  function saveState(state) {
    GM_setValue(CONFIG.storageKey, state);
    log('Saved preference:', state);
  }

  // Matches /, /app, /app/<id>, /gem/<id>, /gem/<id>/<chat>, with optional /u/<n> prefix
  function isChatUrl(urlString = location.href) {
    try {
      const { pathname } = new URL(urlString, location.origin);
      return /^(\/u\/\d+)?(\/(app|gem)(\/.*)?)?\/?$/.test(pathname);
    } catch {
      return false;
    }
  }

  function getPickerButton() {
    return document.querySelector('button[data-test-id="bard-mode-menu-button"]');
  }

  function getMainMenu() {
    return document.querySelector('gem-menu[data-test-id="gem-mode-menu"]');
  }

  function readPickerState(button) {
    return {
      primaryText: cleanText(button.querySelector('.picker-primary-text')?.textContent),
      secondaryText: cleanText(button.querySelector('.picker-secondary-text')?.textContent),
    };
  }

  function needsChange(current, saved) {
    const needModel = saved.primaryText
      ? normalize(current.primaryText) !== normalize(saved.primaryText)
      : Boolean(saved.modeId);
    const needThinking =
      Boolean(saved.thinkingLevel) &&
      normalize(current.secondaryText) !== normalize(saved.thinkingLevel);
    return { needModel, needThinking };
  }

  function isLockedItem(item) {
    const modeId = item.getAttribute('data-mode-id') || '';
    return (
      modeId.startsWith('upsell_') ||
      item.getAttribute('aria-disabled') === 'true' ||
      Boolean(item.querySelector('mat-icon[fonticon="lock"]'))
    );
  }

  function isMenuOpen(button) {
    return (
      button.getAttribute('aria-expanded') === 'true' ||
      Boolean(document.querySelector('gem-menu[data-test-id="gem-mode-menu"][data-visible="true"]'))
    );
  }

  function stopNavigationGuard() {
    if (guardObserver) {
      guardObserver.disconnect();
      guardObserver = null;
    }
    clearTimeout(guardExpiryTimer);
    clearTimeout(guardDebounceTimer);
    guardExpiryTimer = null;
    guardDebounceTimer = null;
  }

  // Watches only <bard-mode-switcher> for a few seconds after switching chats so if
  // Gemini asynchronously loads the old chat's model late, we catch and override it.
  function startNavigationGuard(token, button) {
    stopNavigationGuard();

    const target = button.closest('bard-mode-switcher') || button;
    guardObserver = new MutationObserver(() => {
      if (token !== navToken || isRestoring) return;
      if (routeAttempts >= CONFIG.maxAttemptsPerRoute) {
        stopNavigationGuard();
        return;
      }

      clearTimeout(guardDebounceTimer);
      guardDebounceTimer = setTimeout(() => {
        if (token !== navToken || isRestoring) return;
        const btn = getPickerButton();
        const saved = loadState();
        if (!btn || !saved || isMenuOpen(btn) || btn.getAttribute('aria-disabled') === 'true') {
          return;
        }
        const { needModel, needThinking } = needsChange(readPickerState(btn), saved);
        if (needModel || needThinking) {
          log('Detected late chat-hydration mismatch, restoring...');
          restorePreference(token, { skipSettle: true });
        }
      }, 150);
    });

    guardObserver.observe(target, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['aria-label', 'aria-disabled'],
    });

    guardExpiryTimer = setTimeout(stopNavigationGuard, CONFIG.navigationGuardMs);
  }

  function waitFor(predicate, { root = document.body, timeout = 3000 } = {}) {
    const immediate = predicate();
    if (immediate) return Promise.resolve(immediate);

    return new Promise((resolve) => {
      let settled = false;
      const done = (value) => {
        if (settled) return;
        settled = true;
        observer.disconnect();
        clearTimeout(timer);
        resolve(value);
      };

      const observer = new MutationObserver(() => {
        const result = predicate();
        if (result) done(result);
      });

      observer.observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true,
      });

      const timer = setTimeout(() => done(null), timeout);
    });
  }

  function findModelItem(menu, saved) {
    const items = Array.from(menu.querySelectorAll('gem-menu-item[data-mode-id]')).filter(
      (el) => !isLockedItem(el)
    );

    if (saved.modeId) {
      const byId = items.find((el) => el.getAttribute('data-mode-id') === saved.modeId);
      if (byId) return byId;
    }

    if (saved.primaryText) {
      const target = normalize(saved.primaryText);
      const bySublabel = items.find(
        (el) => normalize(el.querySelector('.sublabel')?.textContent) === target
      );
      if (bySublabel) return bySublabel;

      const byLabel = items.find(
        (el) => normalize(el.querySelector('.label')?.textContent) === target
      );
      if (byLabel) return byLabel;
    }

    return null;
  }

  async function openMainMenu(button) {
    let menu = getMainMenu();
    if (menu) return menu;
    button.click();
    return waitFor(getMainMenu, { timeout: 1500 });
  }

  async function closeMenuIfOpen(button) {
    if (!isMenuOpen(button)) return;

    const shield = document.querySelector('.popover-click-shield');
    if (shield) {
      shield.click();
    } else {
      button.click();
    }

    await waitFor(() => !isMenuOpen(button), { timeout: 500 });

    if (isMenuOpen(button)) {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })
      );
      await waitFor(() => !isMenuOpen(button), { timeout: 300 });
    }
  }

  async function openThinkingSubmenu(trigger) {
    const getSubmenu = () => {
      const controlsId = trigger.getAttribute('aria-controls');
      const byId = controlsId ? document.getElementById(controlsId) : null;
      const menu =
        byId ||
        document.querySelector(
          'gem-menu[data-test-id="gem-mode-menu"] .submenu-container gem-menu[role="menu"]'
        );
      return menu && menu.querySelector('gem-menu-item[role="menuitemradio"]') ? menu : null;
    };

    let submenu = getSubmenu();
    if (submenu) return submenu;

    trigger.dispatchEvent(new PointerEvent('pointerenter', { bubbles: false, pointerType: 'mouse' }));
    trigger.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
    trigger.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));

    submenu = await waitFor(getSubmenu, { timeout: 250 });
    if (submenu) return submenu;

    if (trigger.getAttribute('aria-expanded') !== 'true') {
      trigger.click();
    }

    return waitFor(getSubmenu, { timeout: 1000 });
  }

  async function restorePreference(token, { skipSettle = false } = {}) {
    if (isRestoring || token !== navToken || !isChatUrl()) return;
    if (routeAttempts >= CONFIG.maxAttemptsPerRoute) return;

    const saved = loadState();
    if (!saved || (!saved.modeId && !saved.primaryText)) {
      log('No saved preference yet.');
      return;
    }

    const button = await waitFor(() => {
      if (token !== navToken) return true; // Abort wait early on route change
      const btn = getPickerButton();
      if (!btn || btn.getAttribute('aria-disabled') === 'true') return null;
      return readPickerState(btn).primaryText ? btn : null;
    }, { timeout: 8000 });

    if (!button || button === true || token !== navToken || !isChatUrl()) return;

    // Attach the short-lived guard so late async chat-history loads get caught too
    if (!guardObserver) {
      startNavigationGuard(token, button);
    }

    if (!skipSettle) {
      await sleep(CONFIG.initialSettleMs);
    }

    if (token !== navToken || !isChatUrl() || isMenuOpen(button)) return;

    let current = readPickerState(button);
    const { needModel, needThinking } = needsChange(current, saved);

    if (!needModel && !needThinking) {
      log('Already matches saved preference:', current);
      return;
    }

    routeAttempts += 1;
    isRestoring = true;
    if (CONFIG.hideMenuDuringSwitch) {
      document.documentElement.classList.add(HIDE_CLASS);
    }

    try {
      let menu = null;

      // Step 1: Select model (picking a model closes the dropdown)
      if (needModel) {
        menu = await openMainMenu(button);
        if (!menu || token !== navToken) return;

        const modelItem = findModelItem(menu, saved);
        if (modelItem && modelItem.getAttribute('aria-checked') !== 'true') {
          log('Selecting model:', saved.primaryText || saved.modeId);
          modelItem.click();
          await waitFor(() => !getMainMenu(), { timeout: 1500 });
          await sleep(120);
          menu = null;
          current = readPickerState(button);
        } else if (!modelItem) {
          log('Saved model not found in menu:', saved);
        }
      }

      if (token !== navToken) return;

      // Step 2: Select thinking level (re-opens menu if Step 1 closed it)
      const stillNeedThinking =
        Boolean(saved.thinkingLevel) &&
        normalize(current.secondaryText) !== normalize(saved.thinkingLevel);

      if (stillNeedThinking) {
        menu = menu || (await openMainMenu(button));
        if (!menu || token !== navToken) return;

        const thinkingTrigger = menu.querySelector('gem-menu-item[value="thinking_level"]');
        if (thinkingTrigger) {
          const submenu = await openThinkingSubmenu(thinkingTrigger);
          if (submenu && token === navToken) {
            const targetLevel = normalize(saved.thinkingLevel);
            const levelItem = Array.from(
              submenu.querySelectorAll('gem-menu-item[role="menuitemradio"]')
            ).find((el) => normalize(el.querySelector('.label')?.textContent) === targetLevel);

            if (levelItem && levelItem.getAttribute('aria-checked') !== 'true') {
              log('Selecting thinking level:', saved.thinkingLevel);
              levelItem.click();
              await waitFor(() => !getMainMenu(), { timeout: 1000 });
            }
          }
        } else {
          log('Active model has no thinking level option (e.g. Auto).');
        }
      }

      await closeMenuIfOpen(button);
    } catch (err) {
      console.error('[Gemini Remember Model] Restore error:', err);
    } finally {
      document.documentElement.classList.remove(HIDE_CLASS);
      isRestoring = false;
    }
  }

  // If the user manually interacts with the picker, stop any post-navigation guard immediately
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (isRestoring || !(e.target instanceof Element)) return;
      if (e.target.closest('button[data-test-id="bard-mode-menu-button"]')) {
        stopNavigationGuard();
      }
    },
    true
  );

  // Record user's manual selections (capture phase reads DOM before Angular closes the menu)
  function handleSelectionEvent(target) {
    if (isRestoring || !(target instanceof Element)) return;

    const menuItem = target.closest('gem-menu-item');
    if (!menuItem) return;

    const mainMenu = getMainMenu();
    if (!mainMenu || !mainMenu.contains(menuItem)) return;

    stopNavigationGuard();

    // 1. Model selected
    const modeId = menuItem.getAttribute('data-mode-id');
    if (modeId) {
      if (isLockedItem(menuItem)) return;

      clearTimeout(pendingSyncTimer);
      const pathAtClick = location.pathname;
      const prev = loadState() || {};
      saveState({ ...prev, modeId });

      // Wait briefly for the picker pill to update so we capture exact primary + secondary labels
      pendingSyncTimer = setTimeout(() => {
        if (isRestoring || location.pathname !== pathAtClick) return;
        const btn = getPickerButton();
        if (!btn) return;
        const { primaryText, secondaryText } = readPickerState(btn);
        saveState({
          modeId,
          primaryText: primaryText || prev.primaryText || '',
          thinkingLevel: secondaryText || null,
        });
      }, 300);
      return;
    }

    // 2. Thinking level selected
    if (menuItem.getAttribute('role') === 'menuitemradio') {
      const parentMenu = menuItem.closest('gem-menu[role="menu"]');
      const thinkingTrigger = mainMenu.querySelector('gem-menu-item[value="thinking_level"]');
      const isThinkingSubmenu =
        parentMenu &&
        thinkingTrigger &&
        (parentMenu.id === thinkingTrigger.getAttribute('aria-controls') ||
          Boolean(menuItem.closest('.submenu-container')));

      if (!isThinkingSubmenu) return;

      const thinkingLevel = cleanText(menuItem.querySelector('.label')?.textContent);
      if (!thinkingLevel) return;

      clearTimeout(pendingSyncTimer);
      const selectedModelItem = mainMenu.querySelector(
        'gem-menu-item[data-mode-id][aria-checked="true"]'
      );
      const prev = loadState() || {};
      const btn = getPickerButton();

      saveState({
        modeId: selectedModelItem?.getAttribute('data-mode-id') || prev.modeId || null,
        primaryText: (btn ? readPickerState(btn).primaryText : '') || prev.primaryText || '',
        thinkingLevel,
      });
    }
  }

  document.addEventListener('click', (e) => handleSelectionEvent(e.target), true);
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Enter' || e.key === ' ') handleSelectionEvent(e.target);
    },
    true
  );

  function triggerForCurrentRoute() {
    stopNavigationGuard();
    navToken += 1;
    routeAttempts = 0;

    if (isChatUrl()) {
      restorePreference(navToken);
    }
  }

  function onRouteChange() {
    const currentPath = location.pathname;
    if (currentPath === lastPath) return;
    lastPath = currentPath;

    log('Route changed to:', currentPath);
    triggerForCurrentRoute();
  }

  if (window.navigation && typeof window.navigation.addEventListener === 'function') {
    window.navigation.addEventListener('navigatesuccess', () => setTimeout(onRouteChange, 50));
  } else {
    const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
    for (const method of ['pushState', 'replaceState']) {
      const orig = pageWin.history[method];
      pageWin.history[method] = function (...args) {
        const res = orig.apply(this, args);
        setTimeout(onRouteChange, 50);
        return res;
      };
    }
    window.addEventListener('popstate', () => setTimeout(onRouteChange, 50));
  }

  GM_registerMenuCommand('Clear remembered model & thinking level', () => {
    GM_setValue(CONFIG.storageKey, null);
    log('Cleared saved preference.');
  });

  // Initial page load
  triggerForCurrentRoute();
})();