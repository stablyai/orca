import { webContents } from 'electron'
import { isBrowserClientPageGuest } from '../../../client-pages/lifecycle/browser-client-page-memory-registry'
import { readBrowserMemoryPageDiscardProtection } from '../../browser-page-memory'
import type { BrowserGuestLookup } from './browser-guest-directory'

/** Tells a page's renderer whether its guest may be freed for memory. */
export class BrowserGuestMemoryProtection {
  constructor(
    private readonly guests: Pick<
      BrowserGuestLookup,
      'guestIdByPageId' | 'pageIdByGuestId' | 'rendererIdByPageId' | 'rendererForPage'
    >
  ) {}

  notify(browserPageId: string, guest: Electron.WebContents): void {
    if (this.guests.guestIdByPageId.get(browserPageId) !== guest.id) {
      return
    }
    try {
      this.guests.rendererForPage(browserPageId)?.send('browser:guest-discard-protection-changed', {
        browserPageId,
        ...this.readGuestDiscardProtection(browserPageId, guest)
      })
    } catch {
      // A disposed renderer must not fail a lifecycle terminal.
    }
  }

  readGuestDiscardProtection(
    browserPageId: string,
    guest: Electron.WebContents
  ): ReturnType<typeof readBrowserMemoryPageDiscardProtection> {
    return readBrowserMemoryPageDiscardProtection(
      browserPageId,
      guest,
      this.guests.rendererIdByPageId.get(browserPageId),
      isBrowserClientPageGuest(browserPageId, guest.id)
    )
  }

  invalidate(guest: Electron.WebContents): void {
    const pageId = this.guests.pageIdByGuestId.get(guest.id)
    if (pageId && !guest.isDestroyed() && webContents.fromId(guest.id) === guest) {
      this.notify(pageId, guest)
    }
  }
}
