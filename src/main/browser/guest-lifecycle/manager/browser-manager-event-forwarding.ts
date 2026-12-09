import type {
  BrowserLoadStall,
  BrowserLoadStallEvent,
  BrowserPermissionDeniedEvent,
  BrowserPopupEvent
} from '../../../../shared/browser/guest-lifecycle/browser-guest-events'
import { redactKagiSessionToken } from '../../../../shared/browser/navigation/browser-url'
// oxlint-disable-next-line import/no-cycle -- browser subsystem singleton hub (browserManager); breaking it needs DI and test-mock updates, left for a human
import { BrowserManagerBindings } from './browser-manager-bindings'

export type PendingPermissionEvent = Omit<BrowserPermissionDeniedEvent, 'browserPageId'>

export type PendingPopupEvent = Omit<BrowserPopupEvent, 'browserPageId'>

export abstract class BrowserManagerEventForwarding extends BrowserManagerBindings {
  protected forwardOrQueueGuestLoadFailure(
    guestWebContentsId: number,
    loadError: { code: number; description: string; validatedUrl: string }
  ): void {
    const browserTabId = this.tabIdByWebContentsId.get(guestWebContentsId)
    if (!browserTabId) {
      // Failures can precede registration; registerGuest replays them by guest ID.
      this.pendingLoadFailuresByGuestId.set(guestWebContentsId, loadError)
      return
    }
    this.sendGuestLoadFailure(browserTabId, loadError)
  }

  protected forwardOrQueuePermissionDenied(
    guestWebContentsId: number,
    event: PendingPermissionEvent
  ): void {
    const browserTabId = this.resolveBrowserTabIdForGuestWebContentsId(guestWebContentsId)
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

  protected flushPendingPermissionEvents(browserTabId: string, guestWebContentsId: number): void {
    const pending = this.pendingPermissionEventsByGuestId.get(guestWebContentsId)
    if (!pending?.length) {
      return
    }
    this.pendingPermissionEventsByGuestId.delete(guestWebContentsId)
    for (const event of pending) {
      this.sendPermissionDenied(browserTabId, event)
    }
  }

  protected sendPermissionDenied(browserTabId: string, event: PendingPermissionEvent): void {
    const renderer = this.resolveRendererForBrowserTab(browserTabId)
    if (!renderer) {
      return
    }
    renderer.send('browser:permission-denied', {
      browserPageId: browserTabId,
      ...event
    } satisfies BrowserPermissionDeniedEvent)
  }

  protected forwardOrQueuePopupEvent(guestWebContentsId: number, event: PendingPopupEvent): void {
    const browserTabId = this.resolveBrowserTabIdForGuestWebContentsId(guestWebContentsId)
    if (!browserTabId) {
      // Drop late async popup events (e.g. openPopupInSystemBrowser) once the guest is retired.
      if (!this.policyAttachedGuestIds.has(guestWebContentsId)) {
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

  protected flushPendingPopupEvents(browserTabId: string, guestWebContentsId: number): void {
    const pending = this.pendingPopupEventsByGuestId.get(guestWebContentsId)
    if (!pending?.length) {
      return
    }
    this.pendingPopupEventsByGuestId.delete(guestWebContentsId)
    for (const event of pending) {
      this.sendPopupEvent(browserTabId, event)
    }
  }

  protected sendPopupEvent(browserTabId: string, event: PendingPopupEvent): void {
    // An Orca tab is reported where it is requested and a child window where it opens.
    if (event.action !== 'opened-in-orca') {
      this.pageEvents.emit(browserTabId, {
        kind: 'popup',
        action: event.action,
        origin: event.origin
      })
    }
    const renderer = this.resolveRendererForBrowserTab(browserTabId)
    if (!renderer) {
      return
    }
    renderer.send('browser:popup', {
      browserPageId: browserTabId,
      ...event
    } satisfies BrowserPopupEvent)
  }

  protected sendLoadStall(
    browserPageId: string,
    webContentsId: number,
    stall: BrowserLoadStall | null
  ): void {
    this.resolveRendererForBrowserTab(browserPageId)?.send('browser:load-stall', {
      browserPageId,
      webContentsId,
      stall: stall && { host: stall.host }
    } satisfies BrowserLoadStallEvent)
  }

  protected flushPendingLoadStall(browserTabId: string, guestWebContentsId: number): void {
    const stall = this.pendingLoadStallsByGuestId.get(guestWebContentsId)
    if (stall) {
      this.pendingLoadStallsByGuestId.delete(guestWebContentsId)
      this.loadStallPageIdByGuestId.set(guestWebContentsId, browserTabId)
      this.sendLoadStall(browserTabId, guestWebContentsId, stall)
    }
  }

  protected flushPendingLoadFailure(browserTabId: string, guestWebContentsId: number): void {
    const pending = this.pendingLoadFailuresByGuestId.get(guestWebContentsId)
    if (!pending) {
      return
    }
    this.pendingLoadFailuresByGuestId.delete(guestWebContentsId)
    this.sendGuestLoadFailure(browserTabId, pending)
  }

  protected sendGuestLoadFailure(
    browserTabId: string,
    loadError: { code: number; description: string; validatedUrl: string }
  ): void {
    const renderer = this.resolveRendererForBrowserTab(browserTabId)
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
