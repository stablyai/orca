import { webContents } from 'electron'
import { getLoadedBrowserHub, type BrowserHub } from '../browser/hub/browser-hub-loader'

/** Mirrors the discard IPC's admission, so the notice never counts a tab Memory Saver would keep. */
function canMemorySaverFree(hub: BrowserHub, pageId: string): boolean {
  const { browserManager } = hub
  if (browserManager.isGuestMemoryProtected(pageId)) {
    return false
  }
  const guestId = browserManager.getGuestWebContentsId(pageId)
  const guest = guestId === null ? undefined : webContents.fromId(guestId)
  return (
    !!guest &&
    hub.readBrowserGuestDiscardAdmission(guest, true).protection === 'discardable' &&
    (hub.canReserveBrowserPageDiscard(pageId, guest) ||
      hub.canFreeBrowserClientPageGuest(pageId, guest))
  )
}

/** Asked only when the hidden-tabs notice could show, so idle reads never touch browser state. */
export function countHiddenBrowserPages(hiddenForMs: number): number {
  const hub = getLoadedBrowserHub()
  // No hub means no browser page has ever loaded.
  return hub && Number.isFinite(hiddenForMs) && hiddenForMs > 0
    ? hub
        .getBrowserPageIdleDiscard()
        .countHiddenLoadedPages(hiddenForMs, (pageId) => canMemorySaverFree(hub, pageId))
    : 0
}
