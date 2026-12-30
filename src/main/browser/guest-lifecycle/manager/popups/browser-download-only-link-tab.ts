import { BrowserWindow, webContents } from 'electron'
import { closeBrowserTabInRenderer } from '../../../../runtime/browser/tabs/browser-tab-renderer-close'
import type { ActiveDownload } from '../downloads/browser-active-download'
import type { BrowserPendingNavigations } from '../navigation/browser-pending-navigations'
import type { BrowserGuestLookup } from '../registration/browser-guest-directory'
import type { BrowserLinkTabs } from './browser-link-tabs'

type LinkTabParts = {
  readonly guests: Pick<BrowserGuestLookup, 'guestIdByPageId' | 'rendererForPage'>
  readonly linkTabs: Pick<BrowserLinkTabs, 'openerOf'>
  readonly navigations: Pick<BrowserPendingNavigations, 'isInitialNavigationTo'>
}

/** Closes a tab that a link opened only for this download; returns the page the link was on. */
export function closeDownloadOnlyLinkTab(
  { guests, linkTabs, navigations }: LinkTabParts,
  browserPageId: string,
  download: Pick<ActiveDownload, 'guestWebContentsId' | 'item'>
): string | null {
  // A popup's download is bound to the tab that opened it; that tab stays.
  if (guests.guestIdByPageId.get(browserPageId) !== download.guestWebContentsId) {
    return null
  }
  const openerPageId = linkTabs.openerOf(browserPageId)
  const guest = webContents.fromId(download.guestWebContentsId)
  const renderer = guests.rendererForPage(browserPageId)
  const window = renderer && BrowserWindow.fromWebContents(renderer)
  if (!openerPageId || !guests.guestIdByPageId.has(openerPageId) || !guest || !window) {
    return null
  }
  try {
    if (!navigations.isInitialNavigationTo(guest, download.item.getURL())) {
      return null
    }
  } catch {
    // A finalized item leaves the tab as it was.
    return null
  }
  closeBrowserTabInRenderer(window.id, browserPageId, undefined, { skipReadinessWait: true }).catch(
    (error: unknown) => console.warn('[browser-download] Could not close the empty tab.', error)
  )
  return openerPageId
}
