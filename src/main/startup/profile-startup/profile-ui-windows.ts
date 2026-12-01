import type { BrowserWindow } from 'electron'

const profileWindows = new Set<BrowserWindow>()

export function registerProfileUIWindow(window: BrowserWindow): void {
  profileWindows.add(window)
  window.once('closed', () => profileWindows.delete(window))
}

/** Browser guests, extension windows and utility renderers are not profile UI documents. */
export function getProfileUIWindows(): BrowserWindow[] {
  return [...profileWindows].filter(
    (window) => !window.isDestroyed() && !window.webContents.isDestroyed()
  )
}
