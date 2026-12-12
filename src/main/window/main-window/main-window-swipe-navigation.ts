import { webContents, type BrowserWindow } from 'electron'
import {
  BOT_ITEM_PANE_ATTRIBUTE,
  HISTORY_SWIPE_EXCLUDED_SURFACE_SELECTOR,
  REMOTE_BROWSER_FRAME_SELECTOR,
  REMOTE_BROWSER_PAGE_ID_ATTRIBUTE
} from '../../../shared/history-swipe/history-swipe-surface-targets'
import { browserManager } from '../../browser/guest-lifecycle/manager/browser-manager'
import {
  canAppHistorySwipe,
  routeHistorySwipe,
  sendHistoryNavigation,
  trackAppHistorySwipeAvailability,
  trackHistorySwipe
} from '../../browser/guest-lifecycle/input/history-swipe-tracking'

type HoveredSwipeSurface =
  | 'skip'
  | number
  | { kind: 'remote-page'; id: string }
  | { kind: 'bot-item'; id: string }
  | null

// Returns the hovered local guest's id, 'skip' over an unattached guest or excluded horizontal widget,
// a streamed remote browser page target, an open bot item pane target, else null.
const HOVERED_PAGE_PROBE = `(() => {
  const hovered = Array.from(document.querySelectorAll(':hover')).pop()
  if (hovered && hovered.closest(${JSON.stringify(HISTORY_SWIPE_EXCLUDED_SURFACE_SELECTOR)})) return 'skip'
  const frame = document.querySelector(${JSON.stringify(`${REMOTE_BROWSER_FRAME_SELECTOR}:hover`)})
  if (frame) {
    const id = frame.closest('[' + ${JSON.stringify(REMOTE_BROWSER_PAGE_ID_ATTRIBUTE)} + ']')?.getAttribute(${JSON.stringify(REMOTE_BROWSER_PAGE_ID_ATTRIBUTE)})
    return id ? { kind: 'remote-page', id } : 'skip'
  }
  const itemPane = hovered && hovered.closest('[' + ${JSON.stringify(BOT_ITEM_PANE_ATTRIBUTE)} + ']')
  if (itemPane) {
    const id = itemPane.getAttribute(${JSON.stringify(BOT_ITEM_PANE_ATTRIBUTE)})
    if (id) return { kind: 'bot-item', id }
  }
  const page = document.querySelector('webview:hover')
  if (!page) return null
  try { return page.getWebContentsId() } catch { return 'skip' }
})()`

function isHoveredSurfaceTarget(
  value: unknown
): value is { kind: 'remote-page' | 'bot-item'; id: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    (value.kind === 'remote-page' || value.kind === 'bot-item') &&
    'id' in value &&
    typeof value.id === 'string' &&
    value.id.length > 0
  )
}

/**
 * Two-finger swipes over Orca's own UI step workspace history (pages and open bot items handle their own).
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
    allowAppSurfaceTargets: true,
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
      (hovered: HoveredSwipeSurface) => {
        if (hovered === null) {
          sendHistoryNavigation(host, direction)
          return
        }
        if (hovered === 'skip') {
          return
        }
        if (isHoveredSurfaceTarget(hovered)) {
          if (hovered.kind === 'remote-page') {
            sendHistoryNavigation(host, direction, undefined, { remotePageId: hovered.id })
          } else {
            sendHistoryNavigation(
              host,
              direction,
              undefined,
              direction === 'back' ? { botItemPaneId: hovered.id } : undefined
            )
          }
          return
        }
        const guest = typeof hovered === 'number' ? webContents.fromId(hovered) : undefined
        const browserPageId = guest ? browserManager.getTabIdForWebContentsId(guest.id) : null
        if (guest && !guest.isDestroyed() && guest.hostWebContents === host && browserPageId) {
          sendHistoryNavigation(host, direction, { guest, browserPageId })
        }
      },
      () => {}
    )
  })
}
