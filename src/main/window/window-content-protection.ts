import type { BrowserWindow } from 'electron'

export function setWindowContentProtection(window: BrowserWindow, enabled: boolean): void {
  if (!window.isDestroyed() && typeof window.setContentProtection === 'function') {
    window.setContentProtection(enabled)
  }
}
