import { ipcMain } from 'electron'
import type { BrowserGuestReadFavicon } from '../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import {
  browserNavigationLeavesFaviconOrigin,
  validatedGuestFaviconDataUrl
} from '../../../shared/browser/browser-favicon-url'
import { isBrowserClientPageGuest } from '../../browser/client-pages/lifecycle/browser-client-page-memory-registry'
import { browserManager } from '../../browser/guest-lifecycle/manager/browser-manager'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'

const CHANNEL = 'browser:reportGuestReadFavicon'

export function registerBrowserGuestReadFaviconHandler(): void {
  ipcMain.removeAllListeners(CHANNEL)
  ipcMain.on(CHANNEL, (event, report: BrowserGuestReadFavicon) => {
    if (!isTrustedBrowserRenderer(event.sender) || typeof report?.browserPageId !== 'string') {
      return
    }
    const guest = browserManager.getAuthorizedGuest(report.browserPageId, event.sender.id)
    if (
      guest?.id === report.webContentsId &&
      isBrowserClientPageGuest(report.browserPageId, guest.id) &&
      // The page may have left for another site while its pane read the icon.
      !browserNavigationLeavesFaviconOrigin(
        report.documentUrl,
        browserManager.getInFlightNavigationUrl(guest) ?? guest.getURL()
      )
    ) {
      const icon = validatedGuestFaviconDataUrl(report.faviconUrl)
      browserManager.setHostedPageReadFavicon(report.browserPageId, guest.id, icon)
    }
  })
}
