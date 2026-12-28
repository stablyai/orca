import { webContents } from 'electron'
import { getWorkspaceDocPageGuest } from '../../../document-preview/doc-preview-guest-policy'
import type { BrowserGuestLookup } from './browser-guest-directory'

/** Authorize tools for browsing and document guests; documents stay outside browsing maps. */
export function resolveAuthorizedBrowserGuest(
  guests: Pick<BrowserGuestLookup, 'guestIdByPageId' | 'rendererIdByPageId'>,
  unregisterPage: (browserPageId: string) => void,
  browserTabId: string,
  senderWebContentsId: number
): Electron.WebContents | null {
  const docGuest = getWorkspaceDocPageGuest(browserTabId, senderWebContentsId)
  if (docGuest) {
    return docGuest
  }
  const registeredRenderer = guests.rendererIdByPageId.get(browserTabId)
  if (registeredRenderer == null || registeredRenderer !== senderWebContentsId) {
    return null
  }
  const guestId = guests.guestIdByPageId.get(browserTabId)
  if (guestId == null) {
    return null
  }
  const guest = webContents.fromId(guestId)
  if (!guest || guest.isDestroyed()) {
    // Clear every per-tab entry when a guest is stale.
    unregisterPage(browserTabId)
    return null
  }
  return guest
}
