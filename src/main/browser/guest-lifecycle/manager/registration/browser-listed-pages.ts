import { webContents } from 'electron'
import {
  isBrowserRouteGuestPopup,
  listBrowserRouteGuestPopups
} from '../../../routing/guest-authority/browser-route-guest-popup-ownership'
import type { BrowserPopupPage } from '../../popups/browser-popup-ownership'
import {
  browserPopupPageId,
  browserPopupPageWebContentsId
} from '../../popups/browser-popup-page-id'
import { presentPopupWindow } from '../../popups/presentation/popup-origin-bar-window'
import type { BrowserGuestLookup } from './browser-guest-directory'

/** The pages agents and viewers can name: every tab's, and each live popup's beside its opener. */
export class BrowserListedPages {
  constructor(
    private readonly guests: Pick<
      BrowserGuestLookup,
      | 'guestIdByPageId'
      | 'pageIdByGuestId'
      | 'worktreeIdByPageId'
      | 'sessionProfileIdByPageId'
      | 'popupOwnerByGuestId'
      | 'owningPageId'
      | 'isListedAsServerPage'
    >
  ) {}

  listedPageId(guestWebContentsId: number): string {
    return (
      this.guests.pageIdByGuestId.get(guestWebContentsId) ?? browserPopupPageId(guestWebContentsId)
    )
  }

  // A tab created with a popup-shaped id keeps it; the popup goes unlisted rather than shadow it.
  popupPageGuestId(browserPageId: string): number | null {
    const webContentsId = browserPopupPageWebContentsId(browserPageId)
    return webContentsId !== null &&
      !this.guests.guestIdByPageId.has(browserPageId) &&
      (this.guests.popupOwnerByGuestId.has(webContentsId) ||
        isBrowserRouteGuestPopup(webContentsId))
      ? webContentsId
      : null
  }

  /** A tab's guest, or a popup's window listed as a page beside it. */
  listedPageGuestId(browserPageId: string): number | undefined {
    return (
      this.guests.guestIdByPageId.get(browserPageId) ??
      this.popupPageGuestId(browserPageId) ??
      undefined
    )
  }

  /** A popup page belongs to its opener tab, sharing its workspace and profile. */
  getOwningTabIdForPage(browserPageId: string): string {
    const popupWebContentsId = this.popupPageGuestId(browserPageId)
    const ownerTabId =
      popupWebContentsId === null ? null : this.guests.owningPageId(popupWebContentsId)
    return ownerTabId ?? browserPageId
  }

  getWorktreeIdForTab(browserTabId: string): string | undefined {
    return this.guests.worktreeIdByPageId.get(this.getOwningTabIdForPage(browserTabId))
  }

  getSessionProfileIdForTab(browserTabId: string): string | null {
    return (
      this.guests.sessionProfileIdByPageId.get(this.getOwningTabIdForPage(browserTabId)) ?? null
    )
  }

  /** True for a live popup that must be listed as a streamed session tab for paired viewers. */
  isListedServerPopupPage(browserPageId: string): boolean {
    const webContentsId = this.popupPageGuestId(browserPageId)
    return webContentsId !== null && this.guests.isListedAsServerPage(webContentsId)
  }

  /** Fast O(popups) check used by session-tab notifications to avoid tabList() when no popups exist. */
  hasListedServerPopupPages(worktreeId?: string): boolean {
    if (this.guests.popupOwnerByGuestId.size === 0) {
      return false
    }
    for (const [guestId, owner] of this.guests.popupOwnerByGuestId) {
      if (
        this.guests.isListedAsServerPage(guestId) &&
        (worktreeId === undefined ||
          this.guests.worktreeIdByPageId.get(owner.browserTabId) === worktreeId)
      ) {
        return true
      }
    }
    return false
  }

  /** Native popups (OAuth, payment) keep their opener, so agents reach them as pages beside their tab. */
  getPopupPages(): BrowserPopupPage[] {
    const popupWebContentsIds = new Set([
      ...this.guests.popupOwnerByGuestId.keys(),
      ...listBrowserRouteGuestPopups()
    ])
    const pages: BrowserPopupPage[] = []
    for (const webContentsId of popupWebContentsIds) {
      const browserPageId = browserPopupPageId(webContentsId)
      const openerBrowserPageId = this.guests.owningPageId(webContentsId)
      const popup = webContents.fromId(webContentsId)
      if (
        openerBrowserPageId &&
        !this.guests.guestIdByPageId.has(browserPageId) &&
        popup &&
        !popup.isDestroyed()
      ) {
        pages.push({
          browserPageId,
          webContentsId,
          openerBrowserPageId
        })
      }
    }
    return pages
  }

  /** Shows a popup page's own window; one listed for paired viewers stays hidden here. */
  presentPopupPage(browserPageId: string): void {
    const webContentsId = this.popupPageGuestId(browserPageId)
    if (webContentsId === null || this.guests.isListedAsServerPage(webContentsId)) {
      return
    }
    const popup = webContents.fromId(webContentsId)
    if (popup) {
      presentPopupWindow(popup)
    }
  }

  /** Closes a popup page as the page's own window.close() would; false when it is not a live popup. */
  async closePopupPage(browserPageId: string): Promise<boolean> {
    const page = this.getPopupPages().find((popup) => popup.browserPageId === browserPageId)
    const popup = page ? webContents.fromId(page.webContentsId) : undefined
    if (!popup || popup.isDestroyed()) {
      return false
    }
    // Settle after the agent is handed back to the opener, so its next command lands there.
    await new Promise<void>((resolve) => {
      popup.once('destroyed', () => resolve())
      popup.close()
    })
    return true
  }
}
