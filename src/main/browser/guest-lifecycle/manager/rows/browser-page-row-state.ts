import { webContents } from 'electron'
import { readGuestNavigationState } from '../../navigation/browser-guest-navigation-state'
import { noteGuestFavicons, setGuestFavicon } from '../navigation/browser-guest-tab-favicon'
import {
  httpStatusPathKey,
  recordGuestHttpStatus,
  type GuestHttpStatusEntry
} from '../navigation/browser-main-frame-navigation'
import type { BrowserListedPages } from '../registration/browser-listed-pages'

/** The HTTP status, icon and navigation state a session row shows for a page no renderer here may hold. */
export class BrowserPageRowState {
  private readonly httpStatusByGuestId = new Map<number, GuestHttpStatusEntry>()
  /** Null once a guest is known to show no icon; absent until it says. */
  private readonly faviconUrlByGuestId = new Map<number, string | null>()

  constructor(private readonly listedPages: Pick<BrowserListedPages, 'listedPageGuestId'>) {}

  recordHttpStatus(guest: Electron.WebContents, url: string, httpResponseCode?: number): void {
    recordGuestHttpStatus(this.httpStatusByGuestId, guest, url, httpResponseCode)
  }

  forgetHttpStatus(guestId: number): void {
    this.httpStatusByGuestId.delete(guestId)
  }

  clearHttpStatuses(): void {
    this.httpStatusByGuestId.clear()
  }

  /** True when an icon arrives where there was none. */
  noteFavicons(
    guest: Electron.WebContents,
    browserPageId: string | undefined,
    favicons: string[]
  ): boolean {
    return noteGuestFavicons(this.faviconUrlByGuestId, guest, browserPageId, favicons)
  }

  hasFavicon(guestId: number): boolean {
    return this.faviconUrlByGuestId.has(guestId)
  }

  clearFavicon(guestId: number): void {
    this.faviconUrlByGuestId.set(guestId, null)
  }

  forgetGuest(guestId: number): void {
    this.httpStatusByGuestId.delete(guestId)
    this.faviconUrlByGuestId.delete(guestId)
  }

  /** Null for a guest that shows no icon, undefined for one that has not said yet. */
  readGuestTabFavicon(guestId: number): string | null | undefined {
    return this.faviconUrlByGuestId.get(guestId)
  }

  /** An icon on the page's own loopback, which only its guest could load for this desktop. */
  setHostedPageReadFavicon(browserPageId: string, guestId: number, icon: string | null): void {
    setGuestFavicon(this.faviconUrlByGuestId, guestId, browserPageId, icon)
  }

  getBrowserPageHttpStatus(browserPageId: string): number | null {
    const webContentsId = this.listedPages.listedPageGuestId(browserPageId)
    const entry =
      webContentsId === undefined ? undefined : this.httpStatusByGuestId.get(webContentsId)
    const guest =
      entry && webContentsId !== undefined ? webContents.fromId(webContentsId) : undefined
    if (!entry || !guest || guest.isDestroyed()) {
      return null
    }
    // Same-document route changes to another path no longer describe the committed HTTP response.
    return httpStatusPathKey(guest.getURL()) === entry.pathKey ? entry.status : null
  }

  getBrowserPageRemoteTabFaviconUrl(browserPageId: string): string | null {
    const webContentsId = this.listedPages.listedPageGuestId(browserPageId)
    return webContentsId === undefined
      ? null
      : (this.faviconUrlByGuestId.get(webContentsId) ?? null)
  }

  getBrowserPageNavigationState(
    browserPageId: string
  ): { loading: boolean; canGoBack: boolean; canGoForward: boolean } | null {
    const webContentsId = this.listedPages.listedPageGuestId(browserPageId)
    const guest = webContentsId === undefined ? undefined : webContents.fromId(webContentsId)
    if (!guest || guest.isDestroyed()) {
      return null
    }
    return { loading: guest.isLoadingMainFrame(), ...readGuestNavigationState(guest) }
  }
}
