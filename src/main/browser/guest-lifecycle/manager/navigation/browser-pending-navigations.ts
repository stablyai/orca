import type { PendingMainFrameNavigation } from './browser-main-frame-navigation'
import { isBlankBrowserPopupUrl } from '../../popups/browser-popup-new-tab-intent'
import { browserPagePromptOrigin } from '../../prompts/browser-page-prompts'
import { urlWithoutHash } from '#shared/browser/navigation/browser-url-hash'
import type { BrowserGuestLookup } from '../registration/browser-guest-directory'

/** The main-frame navigation each guest has started but not committed; getURL() still names the outgoing page. */
export class BrowserPendingNavigations {
  private readonly pendingByGuestId = new Map<number, PendingMainFrameNavigation>()
  private readonly commandedOriginByGuest = new WeakMap<Electron.WebContents, string | null>()

  constructor(private readonly guests: Pick<BrowserGuestLookup, 'popupOwner'>) {}

  targetUrl(guestId: number): string | undefined {
    return this.pendingByGuestId.get(guestId)?.currentUrl
  }

  forget(guestId: number): void {
    this.pendingByGuestId.delete(guestId)
  }

  clear(): void {
    this.pendingByGuestId.clear()
  }

  /** A command named this address for the tab, so no page chose it. */
  noteCommanded(guest: Electron.WebContents, url: string): void {
    this.commandedOriginByGuest.set(guest, browserPagePromptOrigin(url))
  }

  start(
    guestId: number,
    url: string,
    startedByOwnPage: boolean,
    kind: 'same-document' | 'with-initiator' | 'without-initiator'
  ): void {
    const pending = this.pendingByGuestId.get(guestId)
    this.pendingByGuestId.set(guestId, {
      currentUrl: url,
      supersededUrls: pending ? [...pending.supersededUrls, pending.currentUrl] : [],
      startedByOwnPage,
      documentLoad:
        kind === 'same-document'
          ? (pending?.documentLoad ?? null)
          : { currentUrl: url, sentToUrl: kind === 'without-initiator' ? url : null }
    })
  }

  /** Corrects a start whose initiating frame was already gone. */
  noteChosenByPage(guestId: number): void {
    const load = this.pendingByGuestId.get(guestId)?.documentLoad
    if (load) {
      load.sentToUrl = null
    }
  }

  redirect(guestId: number, url: string, startedByOwnPage: boolean): void {
    const pending = this.pendingByGuestId.get(guestId)
    if (!pending) {
      this.pendingByGuestId.set(guestId, {
        currentUrl: url,
        supersededUrls: [],
        startedByOwnPage,
        documentLoad: { currentUrl: url, sentToUrl: null }
      })
      return
    }
    pending.currentUrl = url
    pending.documentLoad = { currentUrl: url, sentToUrl: pending.documentLoad?.sentToUrl ?? null }
  }

  fail(guestId: number, failedUrl: string): boolean {
    const pending = this.pendingByGuestId.get(guestId)
    if (!pending) {
      return false
    }
    const supersededIndex = pending.supersededUrls.indexOf(failedUrl)
    if (supersededIndex !== -1) {
      pending.supersededUrls.splice(supersededIndex, 1)
      return false
    }
    if (pending.currentUrl !== failedUrl) {
      return false
    }
    this.pendingByGuestId.delete(guestId)
    return true
  }

  isPopupInitialNavigationTo(guest: Electron.WebContents, url: string): boolean {
    return (
      // A tab is its own owner root; an unowned guest is no popup.
      (this.guests.popupOwner(guest.id)?.rootGuestWebContentsId ?? guest.id) !== guest.id &&
      this.isInitialNavigationTo(guest, url)
    )
  }

  /** Whether a guest that has only held blank pages has a pending, not self-started load of url. */
  isInitialNavigationTo(guest: Electron.WebContents, url: string): boolean {
    const pending = this.pendingByGuestId.get(guest.id)
    return Boolean(
      pending &&
      !pending.startedByOwnPage &&
      pending.supersededUrls.every(isBlankBrowserPopupUrl) &&
      // A View link's #toolbar=0 may not survive into the download's URL chain.
      urlWithoutHash(pending.currentUrl) === urlWithoutHash(url) &&
      guest.navigationHistory.getAllEntries().every((entry) => isBlankBrowserPopupUrl(entry.url))
    )
  }

  /** Where someone sent a guest that is still loading; null for a navigation the page chose. */
  readGuestDestination(guest: Electron.WebContents): string | null {
    const pending = guest.isLoadingMainFrame() ? this.pendingByGuestId.get(guest.id) : undefined
    return pending && !pending.startedByOwnPage ? pending.currentUrl : null
  }

  /** A same-document or abandoned start stays recorded, so only a loading main frame counts. */
  getInFlightNavigationUrl(guest: Electron.WebContents): string | null {
    return guest.isLoadingMainFrame()
      ? (this.pendingByGuestId.get(guest.id)?.currentUrl ?? null)
      : null
  }

  /** The site the main frame waits for, if the tab is on it or a command sent the tab straight to it. */
  awaitedOrigin(guest: Electron.WebContents): string | null {
    const load = guest.isWaitingForResponse()
      ? this.pendingByGuestId.get(guest.id)?.documentLoad
      : null
    if (!load) {
      return null
    }
    const origin = browserPagePromptOrigin(load.currentUrl)
    const isOnSite = origin === browserPagePromptOrigin(guest.getURL())
    if (load.sentToUrl === null) {
      return isOnSite ? origin : null
    }
    const isCommanded = origin === this.commandedOriginByGuest.get(guest)
    return origin === browserPagePromptOrigin(load.sentToUrl) && (isOnSite || isCommanded)
      ? origin
      : null
  }

  // Resolve in-flight targets before getURL(), which still names the outgoing document.
  tabUrl(guest: Electron.WebContents): string {
    return this.pendingByGuestId.get(guest.id)?.currentUrl ?? guest.getURL()
  }
}
