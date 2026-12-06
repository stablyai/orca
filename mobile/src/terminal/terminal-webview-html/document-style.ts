import { paletteForScheme } from '../../theme/mobile-theme'
import { darkColors, radii, textStyles } from '../../ui/theme/tokens'

// Only native WebViews own document roots; injecting these rules on the page would restyle the app beyond terminal unmount.
export const TERMINAL_DOCUMENT_ROOT_STYLE = `  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body {
    background: ${paletteForScheme('dark').terminalBg};
    overflow: hidden;
    width: 100%;
    height: 100%;
  }`

// The thumb sits on terminal content, themed by the desktop rather than the app scheme.
const SCROLL_THUMB_COLOR = paletteForScheme('dark').textSecondary
// The selection menu is app chrome (Paper's menu): native sends the current scheme's tokens
// (set-chrome); Paper's dark values until then.
const CHROME = darkColors
// Paper elevation 1 (menus); the separator ring is the border. Dark draws no visible shadow.
const MENU_SHADOW = '0 1px 1px #00000005, 0 4px 8px -4px #0000000A, 0 16px 24px -8px #0000000F'

// Keep element rules separate from native script strings so pages can inject only host-scoped styles.
export const TERMINAL_DOCUMENT_ELEMENT_STYLE = `  #terminal-container {
    overflow: hidden;
    position: relative;
    width: 100%;
    height: 100%;
  }
  #terminal-container::after {
    content: '';
    position: absolute;
    inset: 0;
    pointer-events: none;
    background-image: var(--terminal-bottom-row-backdrop, none);
  }
  #terminal-surface {
    transform-origin: top left;
    display: inline-block;
  }
  .xterm { -webkit-user-select: none; user-select: none; font-variant-emoji: text; }
  .xterm .xterm-viewport {
    overflow-y: hidden !important;
    scrollbar-width: none !important;
    -ms-overflow-style: none;
  }
  .xterm .xterm-viewport::-webkit-scrollbar {
    display: none !important;
    width: 0 !important;
    height: 0 !important;
    background: transparent !important;
  }
  .xterm .xterm-scrollable-element > .xterm-scrollbar,
  .xterm .xterm-scrollbar {
    display: none !important;
    width: 0 !important;
    opacity: 0 !important;
    pointer-events: none !important;
  }
  #scroll-indicator {
    position: fixed;
    top: 4px;
    right: 3px;
    bottom: 4px;
    width: 3px;
    pointer-events: none;
    opacity: 0;
    transition: opacity 120ms linear;
    z-index: 7;
  }
  #scroll-indicator.visible { opacity: 0.72; }
  #scroll-thumb {
    position: absolute;
    top: 0;
    right: 0;
    width: 3px;
    min-height: 24px;
    border-radius: 999px;
    background: ${SCROLL_THUMB_COLOR};
    will-change: transform, height;
  }
  /* Why: selection overlay sits in unscaled viewport coords, above the
     transformed surface, so handle hit areas and Copy menu positions
     don't depend on getTotalScale() for their on-screen size. */
  #selection-overlay {
    position: fixed;
    top: 0; left: 0; right: 0; bottom: 0;
    pointer-events: none;
    z-index: 10;
    display: none;
  }
  #selection-overlay.active { display: block; }
  .sel-handle {
    position: absolute;
    width: 44px; height: 44px;
    margin-left: -22px; margin-top: -22px;
    pointer-events: auto;
    background: transparent;
  }
  .sel-handle::before {
    content: '';
    position: absolute;
    left: 50%; top: 22px;
    transform: translateX(-50%);
    width: 14px; height: 14px;
    background: var(--sel-accent, ${CHROME.brand});
    border-radius: 50%;
    border: 2px solid var(--sel-surface, ${CHROME.popover});
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.5);
  }
  .sel-handle.start::before { top: 8px; }
  .sel-handle.start::after {
    content: '';
    position: absolute;
    left: 50%; top: 22px;
    transform: translateX(-50%);
    width: 2px; height: 16px;
    background: var(--sel-accent, ${CHROME.brand});
  }
  .sel-handle.end::before { top: 22px; }
  .sel-handle.end::after {
    content: '';
    position: absolute;
    left: 50%; top: 6px;
    transform: translateX(-50%);
    width: 2px; height: 16px;
    background: var(--sel-accent, ${CHROME.brand});
  }
  #sel-menu {
    position: absolute;
    pointer-events: auto;
    background: var(--sel-surface, ${CHROME.popover});
    border: 1px solid var(--sel-line, ${CHROME.separator});
    border-radius: ${radii.lg}px;
    box-shadow: ${MENU_SHADOW};
    display: flex;
    overflow: hidden;
    transform: translateY(-100%);
    margin-top: -12px;
    user-select: none;
    -webkit-user-select: none;
  }
  #sel-menu button {
    min-height: 44px;
    background: transparent;
    border: none;
    color: var(--sel-text, ${CHROME.foreground});
    font: 400 ${textStyles.body.fontSize}px/${textStyles.body.lineHeight}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    padding: 0 16px;
    cursor: pointer;
  }
  #sel-menu button:active { background: var(--sel-pressed, ${CHROME.fillPressed}); }
  #sel-menu button + button { border-left: 0.5px solid var(--sel-line, ${CHROME.separator}); }`

export const TERMINAL_DOCUMENT_STYLE = `${TERMINAL_DOCUMENT_ROOT_STYLE}
${TERMINAL_DOCUMENT_ELEMENT_STYLE}`
