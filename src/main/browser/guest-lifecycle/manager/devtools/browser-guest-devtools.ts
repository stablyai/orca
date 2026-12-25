import { webContents } from 'electron'
import type { BrowserDevToolsDockBounds } from '../../../../../shared/browser/devtools/browser-devtools-dock'
import { BrowserGuestDevToolsDock } from '../../devtools/browser-guest-devtools-dock'
import { readBrowserGuestSemanticVisibility } from '../registration/browser-guest-idle-protection'

type BrowserGuestDevToolsHost = {
  readonly guestIdByPageId: ReadonlyMap<string, number>
  readonly offscreenGuestIds: ReadonlySet<number>
  rendererForPage: (browserPageId: string) => Electron.WebContents | null
  /** Drops a page whose guest turned out to be gone. */
  unregisterPage: (browserPageId: string) => void
}

/** Opens, places and closes a page's DevTools, docked in the pane or in their own window. */
export class BrowserGuestDevTools {
  private readonly dock = new BrowserGuestDevToolsDock()

  constructor(private readonly host: BrowserGuestDevToolsHost) {}

  async open(
    browserTabId: string,
    inspectAt?: { x: number; y: number },
    options?: { detach?: boolean }
  ): Promise<boolean> {
    const guest = this.resolveGuest(browserTabId)
    if (!guest) {
      return false
    }
    const renderer = this.host.rendererForPage(browserTabId)
    const operation = this.dock.beginOpen(
      guest,
      () =>
        this.host.guestIdByPageId.get(browserTabId) === guest.id &&
        !this.host.offscreenGuestIds.has(guest.id) &&
        (!renderer ||
          (this.host.rendererForPage(browserTabId) === renderer && !renderer.isDestroyed()))
    )
    const notify = (docked: boolean): void => {
      const currentGuestId = this.host.guestIdByPageId.get(browserTabId)
      if (
        renderer &&
        !renderer.isDestroyed() &&
        (currentGuestId === undefined ||
          currentGuestId === guest.id ||
          (!docked && !this.dock.isDocked(currentGuestId)))
      ) {
        renderer.send('browser:devToolsDockChanged', { browserPageId: browserTabId, docked })
      }
    }
    try {
      let docked = false
      if (!options?.detach && renderer) {
        docked = await this.dock.open(guest, () => notify(false), operation)
        if (!operation.isCurrent()) {
          return false
        }
      }
      if (!docked && !(await this.dock.openDetached(guest, operation))) {
        return false
      }
      if (!operation.isCurrent()) {
        return false
      }
      if (docked) {
        notify(true)
      }
      if (!operation.isCurrent()) {
        return false
      }
      if (inspectAt) {
        // Open first: inspectElement alone opens Electron's own DevTools and bypasses the dock.
        guest.inspectElement(inspectAt.x, inspectAt.y)
      }
      return true
    } finally {
      operation.finish()
    }
  }

  close(browserTabId: string): void {
    const guest = this.resolveGuest(browserTabId)
    if (guest) {
      this.closeForGuest(guest)
    }
  }

  /** Closes the page's DevTools wherever they are: docked in the pane or in their own window. */
  closeForGuest(guest: Electron.WebContents): void {
    const docked = this.dock.isDocked(guest.id)
    void this.dock.close(guest.id)
    if (!docked && !guest.isDestroyed()) {
      guest.closeDevTools()
    }
  }

  /** A docked host outliving its guest would stay painted over the pane. */
  retireGuest(guestWebContentsId: number): void {
    void this.dock.close(guestWebContentsId).catch(() => {
      console.warn('[BrowserManager] Retired guest developer tools close failed')
    })
  }

  /** Handles a managed page or its DevTools; hidden pages yield to the invoking window. */
  toggleForFocusedPage(
    focused: Electron.WebContents,
    window: Electron.BrowserWindow | null
  ): boolean {
    for (const [browserTabId, guestId] of this.host.guestIdByPageId) {
      const guest = webContents.fromId(guestId)
      if (!guest || guest.isDestroyed()) {
        continue
      }
      if (guest.devToolsWebContents === focused) {
        this.closeForGuest(guest)
        return true
      }
      if (guest !== focused) {
        continue
      }
      if (
        window &&
        (this.host.rendererForPage(browserTabId) !== window.webContents ||
          readBrowserGuestSemanticVisibility(guest) !== true)
      ) {
        // A retained guest can inherit root-view focus; never pass it back to native routing.
        window.webContents.toggleDevTools()
        return true
      }
      if (
        this.dock.isOpening(guest.id) ||
        this.dock.isDocked(guest.id) ||
        guest.isDevToolsOpened()
      ) {
        this.closeForGuest(guest)
      } else {
        void this.open(browserTabId)
      }
      return true
    }
    return false
  }

  setDockBounds(
    browserTabId: string,
    bounds: BrowserDevToolsDockBounds | null,
    snapshot: boolean
  ): Promise<string | null> {
    const guestId = this.host.guestIdByPageId.get(browserTabId)
    return guestId === undefined
      ? Promise.resolve(null)
      : this.dock.setBounds(guestId, bounds, snapshot)
  }

  private resolveGuest(browserTabId: string): Electron.WebContents | null {
    const webContentsId = this.host.guestIdByPageId.get(browserTabId)
    if (!webContentsId) {
      return null
    }
    const guest = webContents.fromId(webContentsId)
    if (!guest || guest.isDestroyed()) {
      this.host.unregisterPage(browserTabId)
      return null
    }
    // Offscreen DevTools would open on the server desktop without a route back to the client.
    return this.host.offscreenGuestIds.has(webContentsId) ? null : guest
  }
}
