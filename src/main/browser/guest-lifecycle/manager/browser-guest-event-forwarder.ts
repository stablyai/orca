import type {
  BrowserLoadStall,
  BrowserLoadStallEvent,
  BrowserPermissionDeniedEvent,
  BrowserPopupEvent
} from '../../../../shared/browser/guest-lifecycle/browser-guest-events'
import { redactKagiSessionToken } from '../../../../shared/browser/navigation/browser-url'
import type { BrowserPageEvents } from '../page-activity/browser-page-events'

type PendingPermissionEvent = Omit<BrowserPermissionDeniedEvent, 'browserPageId'>

type PendingPopupEvent = Omit<BrowserPopupEvent, 'browserPageId'>

type GuestLoadFailure = { code: number; description: string; validatedUrl: string }

type BrowserGuestEventForwarderHost = {
  /** Pages registered to a guest itself; popups have none. */
  readonly pageIdByGuestId: ReadonlyMap<number, string>
  readonly policyAttachedGuestIds: ReadonlySet<number>
  emitPageEvent: BrowserPageEvents['emit']
  /** The guest's own page, or its opener's for a popup. */
  owningPageId: (guestWebContentsId: number) => string | null
  rendererForPage: (browserPageId: string) => Electron.WebContents | null
}

/** Tells a page's renderer what its guest did; events that precede registration wait for the page. */
export class BrowserGuestEventForwarder {
  private readonly pendingLoadFailuresByGuestId = new Map<number, GuestLoadFailure>()
  private readonly pendingLoadStallsByGuestId = new Map<number, BrowserLoadStall>()
  /** The page showing a guest's stall; cleanup unmaps the guest before its clear is sent. */
  private readonly loadStallPageIdByGuestId = new Map<number, string>()
  private readonly pendingPermissionEventsByGuestId = new Map<number, PendingPermissionEvent[]>()
  private readonly pendingPopupEventsByGuestId = new Map<number, PendingPopupEvent[]>()

  constructor(private readonly host: BrowserGuestEventForwarderHost) {}

  /** Replays, in this order, what a guest did before its page was registered. */
  flushPending(browserTabId: string, guestWebContentsId: number): void {
    this.flushPendingLoadFailure(browserTabId, guestWebContentsId)
    this.flushPendingLoadStall(browserTabId, guestWebContentsId)
    this.flushPendingPermissionEvents(browserTabId, guestWebContentsId)
    this.flushPendingPopupEvents(browserTabId, guestWebContentsId)
  }

  dropPendingLoadFailure(guestWebContentsId: number): void {
    this.pendingLoadFailuresByGuestId.delete(guestWebContentsId)
  }

  /** Keeps the stall's page: the guest's policy cleanup still has to clear it there. */
  dropPending(guestWebContentsId: number): void {
    this.pendingLoadFailuresByGuestId.delete(guestWebContentsId)
    this.pendingLoadStallsByGuestId.delete(guestWebContentsId)
    this.pendingPermissionEventsByGuestId.delete(guestWebContentsId)
    this.pendingPopupEventsByGuestId.delete(guestWebContentsId)
  }

  clear(): void {
    this.pendingLoadFailuresByGuestId.clear()
    this.pendingLoadStallsByGuestId.clear()
    this.loadStallPageIdByGuestId.clear()
    this.pendingPermissionEventsByGuestId.clear()
    this.pendingPopupEventsByGuestId.clear()
  }

  reportLoadFailure(guestWebContentsId: number, loadError: GuestLoadFailure): void {
    const browserTabId = this.host.pageIdByGuestId.get(guestWebContentsId)
    if (!browserTabId) {
      // Failures can precede registration; registerGuest replays them by guest ID.
      this.pendingLoadFailuresByGuestId.set(guestWebContentsId, loadError)
      return
    }
    this.sendGuestLoadFailure(browserTabId, loadError)
  }

  reportPermissionDenied(guestWebContentsId: number, event: PendingPermissionEvent): void {
    const browserTabId = this.host.owningPageId(guestWebContentsId)
    if (!browserTabId) {
      const pending = this.pendingPermissionEventsByGuestId.get(guestWebContentsId) ?? []
      pending.push(event)
      if (pending.length > 5) {
        pending.shift()
      }
      this.pendingPermissionEventsByGuestId.set(guestWebContentsId, pending)
      return
    }
    this.sendPermissionDenied(browserTabId, event)
  }

  private flushPendingPermissionEvents(browserTabId: string, guestWebContentsId: number): void {
    const pending = this.pendingPermissionEventsByGuestId.get(guestWebContentsId)
    if (!pending?.length) {
      return
    }
    this.pendingPermissionEventsByGuestId.delete(guestWebContentsId)
    for (const event of pending) {
      this.sendPermissionDenied(browserTabId, event)
    }
  }

  private sendPermissionDenied(browserTabId: string, event: PendingPermissionEvent): void {
    const renderer = this.host.rendererForPage(browserTabId)
    if (!renderer) {
      return
    }
    renderer.send('browser:permission-denied', {
      browserPageId: browserTabId,
      ...event
    } satisfies BrowserPermissionDeniedEvent)
  }

  reportPopup(guestWebContentsId: number, event: PendingPopupEvent): void {
    const browserTabId = this.host.owningPageId(guestWebContentsId)
    if (!browserTabId) {
      // Drop late async popup events (e.g. openPopupInSystemBrowser) once the guest is retired.
      if (!this.host.policyAttachedGuestIds.has(guestWebContentsId)) {
        return
      }
      const pending = this.pendingPopupEventsByGuestId.get(guestWebContentsId) ?? []
      pending.push(event)
      if (pending.length > 5) {
        pending.shift()
      }
      this.pendingPopupEventsByGuestId.set(guestWebContentsId, pending)
      return
    }
    this.sendPopupEvent(browserTabId, event)
  }

  private flushPendingPopupEvents(browserTabId: string, guestWebContentsId: number): void {
    const pending = this.pendingPopupEventsByGuestId.get(guestWebContentsId)
    if (!pending?.length) {
      return
    }
    this.pendingPopupEventsByGuestId.delete(guestWebContentsId)
    for (const event of pending) {
      this.sendPopupEvent(browserTabId, event)
    }
  }

  private sendPopupEvent(browserTabId: string, event: PendingPopupEvent): void {
    // An Orca tab is reported where it is requested and a child window where it opens.
    if (event.action !== 'opened-in-orca') {
      this.host.emitPageEvent(browserTabId, {
        kind: 'popup',
        action: event.action,
        origin: event.origin
      })
    }
    const renderer = this.host.rendererForPage(browserTabId)
    if (!renderer) {
      return
    }
    renderer.send('browser:popup', {
      browserPageId: browserTabId,
      ...event
    } satisfies BrowserPopupEvent)
  }

  reportLoadStall(guestWebContentsId: number, stall: BrowserLoadStall | null): void {
    const mappedPageId = this.host.pageIdByGuestId.get(guestWebContentsId)
    if (!stall) {
      this.pendingLoadStallsByGuestId.delete(guestWebContentsId)
      // Cleanup unmaps a replaced guest before disposing it, so the clear goes to the page that saw the stall.
      const stalledPageId = this.loadStallPageIdByGuestId.get(guestWebContentsId) ?? mappedPageId
      this.loadStallPageIdByGuestId.delete(guestWebContentsId)
      if (stalledPageId) {
        this.sendLoadStall(stalledPageId, guestWebContentsId, null)
      }
    } else if (mappedPageId) {
      this.loadStallPageIdByGuestId.set(guestWebContentsId, mappedPageId)
      this.sendLoadStall(mappedPageId, guestWebContentsId, stall)
    } else {
      // Registration replays it, like a load failure that precedes it.
      this.pendingLoadStallsByGuestId.set(guestWebContentsId, stall)
    }
  }

  private sendLoadStall(
    browserPageId: string,
    webContentsId: number,
    stall: BrowserLoadStall | null
  ): void {
    this.host.rendererForPage(browserPageId)?.send('browser:load-stall', {
      browserPageId,
      webContentsId,
      stall: stall && { host: stall.host }
    } satisfies BrowserLoadStallEvent)
  }

  private flushPendingLoadStall(browserTabId: string, guestWebContentsId: number): void {
    const stall = this.pendingLoadStallsByGuestId.get(guestWebContentsId)
    if (stall) {
      this.pendingLoadStallsByGuestId.delete(guestWebContentsId)
      this.loadStallPageIdByGuestId.set(guestWebContentsId, browserTabId)
      this.sendLoadStall(browserTabId, guestWebContentsId, stall)
    }
  }

  private flushPendingLoadFailure(browserTabId: string, guestWebContentsId: number): void {
    const pending = this.pendingLoadFailuresByGuestId.get(guestWebContentsId)
    if (!pending) {
      return
    }
    this.pendingLoadFailuresByGuestId.delete(guestWebContentsId)
    this.sendGuestLoadFailure(browserTabId, pending)
  }

  private sendGuestLoadFailure(browserTabId: string, loadError: GuestLoadFailure): void {
    const renderer = this.host.rendererForPage(browserTabId)
    if (!renderer) {
      return
    }
    renderer.send('browser:guest-load-failed', {
      browserPageId: browserTabId,
      loadError: {
        ...loadError,
        validatedUrl: redactKagiSessionToken(loadError.validatedUrl)
      }
    })
  }
}
