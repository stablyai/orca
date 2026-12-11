import { webContents, type BrowserWindow } from 'electron'
import { getLoadedBrowserManager } from '../../browser/guest-lifecycle/manager/browser-manager-slot'
import {
  canAppHistorySwipe,
  routeHistorySwipe,
  sendHistoryNavigation,
  trackAppHistorySwipeAvailability,
  trackHistorySwipe
} from '../../browser/guest-lifecycle/input/history-swipe-tracking'

// Returns the hovered local guest's id, 'skip' over a remote frame or an unattached guest, else null.
const HOVERED_PAGE_PROBE = `(() => {
  if (document.querySelector('[data-testid="remote-browser-frame"]:hover')) return 'skip'
  const page = document.querySelector('webview:hover')
  if (!page) return null
  try { return page.getWebContentsId() } catch { return 'skip' }
})()`

/**
 * Two-finger swipes over Orca's own UI step workspace history (pages handle their own swipes).
 * The native `swipe` event covers three-finger page swipes and devices that emit it.
 */
export function installMainWindowSwipeNavigation(mainWindow: BrowserWindow): void {
  if (process.platform !== 'darwin') {
    return
  }
  const host = mainWindow.webContents
  const cleanupAvailability = trackAppHistorySwipeAvailability(host)
  const cleanupSwipe = trackHistorySwipe({
    contents: host,
    isSuppressed: () => false,
    canNavigate: (direction) => canAppHistorySwipe(host, direction),
    onUpdate: (update) => routeHistorySwipe(host, update)
  })
  mainWindow.once('closed', () => {
    cleanupSwipe()
    cleanupAvailability()
  })
  mainWindow.on('swipe', (_event, swipe: string) => {
    if (swipe !== 'left' && swipe !== 'right') {
      return
    }
    if (host.isDestroyed()) {
      return
    }
    // Electron emits 'left' for NSEvent deltaX == 1.0 (Back in WebKit/Safari) and 'right' for -1.0.
    const direction = swipe === 'left' ? 'back' : 'forward'
    host.executeJavaScript(HOVERED_PAGE_PROBE).then(
      (hovered: unknown) => {
        if (hovered === null) {
          sendHistoryNavigation(host, direction)
          return
        }
        const guest = typeof hovered === 'number' ? webContents.fromId(hovered) : undefined
        const browserPageId = guest
          ? (getLoadedBrowserManager()?.getTabIdForWebContentsId(guest.id) ?? null)
          : null
        if (guest && !guest.isDestroyed() && guest.hostWebContents === host && browserPageId) {
          sendHistoryNavigation(host, direction, { guest, browserPageId })
        }
      },
      () => {}
    )
  })
}
