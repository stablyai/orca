import type { BrowserWindowConstructorOptions } from 'electron'

/**
 * The action popup's window chrome: frameless and fixed under its button. Why square corners:
 * the system's rounded corners clip the page, and extensions draw their own frame to the edge
 * (Dark Reader's 2px border), so a rounded mask cut that frame away at every corner. Showing
 * exactly what the extension draws is how its own popup is meant to look.
 */
export const BROWSER_EXTENSION_POPUP_WINDOW_CHROME = {
  frame: false,
  roundedCorners: false,
  hasShadow: true,
  resizable: false,
  movable: false,
  minimizable: false,
  maximizable: false,
  fullscreenable: false,
  skipTaskbar: true
} as const satisfies BrowserWindowConstructorOptions
