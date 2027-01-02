import { urlWithoutHash } from '#shared/browser/navigation/browser-url-hash'
import { keepBrowserDocument } from '../guest-lifecycle/browser-guest-document'
import { browserManager } from '../guest-lifecycle/manager/browser-manager'
import { isRemoteCliDrivenGuest } from '../desktop-browser-bridge/remote-cli-driven-workspaces'
import { noticeDocPreviewDownloadBlocked } from '../document-preview/doc-preview-download-block-notice'

/** A navigation that becomes a download ends without an event; another download changes nothing. */
const keepDocumentOfDownload = (guest: Electron.WebContents, item: Electron.DownloadItem): void => {
  const pendingUrl = browserManager.getInFlightNavigationUrl(guest)
  if (pendingUrl && urlWithoutHash(pendingUrl) === urlWithoutHash(item.getURL())) {
    keepBrowserDocument(guest)
  }
}

/** A blank popup whose opener-started first load became this download would linger empty. */
const closeDownloadOnlyPopup = (guest: Electron.WebContents, item: Electron.DownloadItem): void => {
  try {
    // Electron emits no did-fail-load for the download's ERR_ABORTED, so the load stays pending.
    if (browserManager.isPopupInitialNavigationTo(guest, item.getURL())) {
      guest.close()
    }
  } catch {
    // A finalized item or a popup torn down mid-check leaves the window as it was.
  }
}

export const handleWillDownload = (
  event: Electron.Event,
  item: Electron.DownloadItem,
  webContents: Electron.WebContents
): void => {
  keepDocumentOfDownload(webContents, item)
  // Prevent SSH-driven pages from writing host-chosen files into desktop Downloads; only the
  // host agent's own download may start, and its file goes back to the host.
  if (
    isRemoteCliDrivenGuest(webContents.id) &&
    !browserManager.downloadClaims.awaitsHostRelay(webContents.id, item)
  ) {
    event.preventDefault()
    console.info('[desktop-browser-bridge] refused a download from a page an SSH host drives')
    closeDownloadOnlyPopup(webContents, item)
    return
  }
  browserManager.downloadIntake.handleWillDownload({ guestWebContentsId: webContents.id, item })
  closeDownloadOnlyPopup(webContents, item)
}

// will-download omits the partition; attach each partition's selected policy to its session.
export const handleDeniedWillDownload = (
  event: Electron.Event,
  item: Electron.DownloadItem,
  webContents: Electron.WebContents
): void => {
  event.preventDefault()
  keepDocumentOfDownload(webContents, item)
  noticeDocPreviewDownloadBlocked(webContents)
}

export type BrowserPartitionDownloadPolicy = 'route' | 'deny'
