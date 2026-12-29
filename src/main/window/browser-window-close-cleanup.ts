import { getLoadedBrowserHub } from '../browser/hub/browser-hub-loader'
import { hasFullTrustWindow } from './app-window-registry'

export function clearBrowserTabMutes(): void {
  getLoadedBrowserHub()?.browserManager.windowPageRows.clearTabMutes()
}

export function cleanupClosedWindowBrowserGuests(rendererWebContentsId: number): void {
  const browserManager = getLoadedBrowserHub()?.browserManager
  if (hasFullTrustWindow()) {
    browserManager?.unregisterGuestsForRenderer(rendererWebContentsId)
  } else {
    browserManager?.unregisterAll()
  }
}
