import { webContents } from 'electron'
import type { ManagedBrowserGuestContext } from '../../../certificate-trust/browser-certificate-challenge'
import { resolveBrowserRouteGuestPopupOpener } from '../../../routing/guest-authority/browser-route-guest-popup-ownership'
import type { PopupOwnerContext } from '../../popups/browser-popup-ownership'
import type { BrowserPagePromptTarget } from '../../prompts/browser-page-prompts'
import { browserPagePromptStreamTarget } from '../../prompts/browser-page-prompt-viewers'

type PageBinding = {
  browserPageId: string
  guestId: number
  sessionProfileId: string | null
  /** Absent leaves the page's earlier one in place. */
  rendererId?: number
  workspaceId?: string
  worktreeId?: string
}

/** What the manager's other parts may read; every change is a method of the directory. */
export type BrowserGuestLookup = {
  readonly guestIdByPageId: ReadonlyMap<string, number>
  readonly pageIdByGuestId: ReadonlyMap<number, string>
  readonly rendererIdByPageId: ReadonlyMap<string, number>
  readonly workspaceIdByPageId: ReadonlyMap<string, string>
  readonly worktreeIdByPageId: ReadonlyMap<string, string>
  readonly sessionProfileIdByPageId: ReadonlyMap<string, string | null>
  readonly popupOwnerByGuestId: ReadonlyMap<number, PopupOwnerContext>
  readonly popupGuestIdsByTabId: ReadonlyMap<string, ReadonlySet<number>>
  readonly policyAttachedGuestIds: ReadonlySet<number>
  readonly offscreenGuestIds: ReadonlySet<number>
} & Pick<
  BrowserGuestDirectory,
  | 'rendererForPage'
  | 'owningPageId'
  | 'popupOwner'
  | 'getRendererContextForGuest'
  | 'resolvePagePromptTarget'
  | 'isListedAsServerPage'
  | 'guestIdsInTab'
  | 'getManagedBrowserGuestContext'
>

/** Which page, popup, window and workspace each admitted guest belongs to. */
export class BrowserGuestDirectory {
  readonly guestIdByPageId = new Map<string, number>()
  readonly pageIdByGuestId = new Map<number, string>()
  readonly rendererIdByPageId = new Map<string, number>()
  // Capture activates by workspace ID while guests are keyed by page ID.
  readonly workspaceIdByPageId = new Map<string, string>()
  readonly worktreeIdByPageId = new Map<string, string>()
  readonly popupOwnerByGuestId = new Map<number, PopupOwnerContext>()
  readonly popupGuestIdsByTabId = new Map<string, Set<number>>()
  readonly policyAttachedGuestIds = new Set<number>()
  readonly offscreenGuestIds = new Set<number>()
  readonly sessionProfileIdByPageId = new Map<string, string | null>()
  // Popups opened by a paired viewer on a desktop-hosted streamed page stay hidden here and stream as tabs.
  private readonly viewerStreamedPopupGuestIds = new Set<number>()

  /** Records that a guest's policies are being installed; registration trusts no other guest. */
  admit(guestId: number): void {
    this.policyAttachedGuestIds.add(guestId)
  }

  markOffscreen(guestId: number): void {
    this.offscreenGuestIds.add(guestId)
  }

  markViewerStreamed(popupGuestId: number): void {
    this.viewerStreamedPopupGuestIds.add(popupGuestId)
  }

  setPopupOwner(popupGuestId: number, owner: PopupOwnerContext): void {
    this.deletePopupOwner(popupGuestId)
    this.popupOwnerByGuestId.set(popupGuestId, owner)
    let tabPopups = this.popupGuestIdsByTabId.get(owner.browserTabId)
    if (!tabPopups) {
      tabPopups = new Set<number>()
      this.popupGuestIdsByTabId.set(owner.browserTabId, tabPopups)
    }
    tabPopups.add(popupGuestId)
  }

  private deletePopupOwner(popupGuestId: number): void {
    const owner = this.popupOwnerByGuestId.get(popupGuestId)
    if (!owner) {
      return
    }
    this.popupOwnerByGuestId.delete(popupGuestId)
    const tabPopups = this.popupGuestIdsByTabId.get(owner.browserTabId)
    if (tabPopups) {
      tabPopups.delete(popupGuestId)
      if (tabPopups.size === 0) {
        this.popupGuestIdsByTabId.delete(owner.browserTabId)
      }
    }
  }

  bindPage(page: PageBinding): void {
    const { browserPageId, guestId } = page
    this.guestIdByPageId.set(browserPageId, guestId)
    this.pageIdByGuestId.set(guestId, browserPageId)
    if (page.workspaceId) {
      this.workspaceIdByPageId.set(browserPageId, page.workspaceId)
    }
    this.sessionProfileIdByPageId.set(browserPageId, page.sessionProfileId)
    if (page.rendererId !== undefined) {
      this.rendererIdByPageId.set(browserPageId, page.rendererId)
    }
    if (page.worktreeId) {
      this.worktreeIdByPageId.set(browserPageId, page.worktreeId)
    }
  }

  /** Leaves a replaced guest attached, so a failed swap can bind it again. */
  unbindGuest(guestId: number): void {
    this.pageIdByGuestId.delete(guestId)
  }

  /** Forgets a page unless a replacement guest took it over; true when it is gone. */
  unbindPage(browserPageId: string, guestId: number | undefined, keepRenderer: boolean): boolean {
    if (guestId !== undefined && this.pageIdByGuestId.get(guestId) === browserPageId) {
      this.pageIdByGuestId.delete(guestId)
    }
    const current = this.guestIdByPageId.get(browserPageId)
    // A disposer may synchronously install a replacement under this logical page.
    if (current !== undefined && current !== guestId) {
      return false
    }
    this.guestIdByPageId.delete(browserPageId)
    if (!keepRenderer) {
      this.rendererIdByPageId.delete(browserPageId)
    }
    this.workspaceIdByPageId.delete(browserPageId)
    this.sessionProfileIdByPageId.delete(browserPageId)
    this.worktreeIdByPageId.delete(browserPageId)
    return true
  }

  /** For a page whose downloads outlived it; `unbindPage` kept its renderer until they settled. */
  forgetRenderer(browserPageId: string): void {
    this.rendererIdByPageId.delete(browserPageId)
  }

  /** The first half of a guest's retirement: it shows no page and passes no admission check. */
  revokeGuest(guestId: number): void {
    const browserPageId = this.pageIdByGuestId.get(guestId)
    if (browserPageId && this.guestIdByPageId.get(browserPageId) === guestId) {
      this.guestIdByPageId.delete(browserPageId)
    }
    this.pageIdByGuestId.delete(guestId)
    this.policyAttachedGuestIds.delete(guestId)
  }

  /** The second half: its origin is forgotten and, for a page's own guest, its popups lose their owner. */
  forgetGuest(guestId: number, wasPrimaryGuest: boolean): void {
    this.offscreenGuestIds.delete(guestId)
    this.viewerStreamedPopupGuestIds.delete(guestId)
    this.deletePopupOwner(guestId)
    // Revoke popup authorization as soon as the owner retires, before child destruction.
    if (wasPrimaryGuest) {
      for (const [popupGuestId, owner] of this.popupOwnerByGuestId) {
        if (owner.rootGuestWebContentsId === guestId) {
          this.deletePopupOwner(popupGuestId)
          this.viewerStreamedPopupGuestIds.delete(popupGuestId)
        }
      }
    }
  }

  clearAdmissions(): void {
    this.policyAttachedGuestIds.clear()
    this.offscreenGuestIds.clear()
    this.viewerStreamedPopupGuestIds.clear()
  }

  clearBindings(): void {
    this.pageIdByGuestId.clear()
    this.popupOwnerByGuestId.clear()
    this.popupGuestIdsByTabId.clear()
    this.worktreeIdByPageId.clear()
    this.sessionProfileIdByPageId.clear()
  }

  rendererForPage(
    browserTabId: string,
    rendererWebContentsId: number | null | undefined = this.rendererIdByPageId.get(browserTabId)
  ): Electron.WebContents | null {
    if (!rendererWebContentsId) {
      return null
    }
    const renderer = webContents.fromId(rendererWebContentsId)
    if (!renderer || renderer.isDestroyed()) {
      return null
    }
    return renderer
  }

  getRendererContextForGuest(
    guestWebContentsId: number
  ): { browserPageId: string; renderer: Electron.WebContents } | null {
    const browserPageId = this.owningPageId(guestWebContentsId)
    const renderer = browserPageId ? this.rendererForPage(browserPageId) : null
    return browserPageId && renderer ? { browserPageId, renderer } : null
  }

  resolvePagePromptTarget(guest: Electron.WebContents): BrowserPagePromptTarget | null {
    // Hidden viewer-streamed popups must route prompts to the stream, never the host window.
    const context = this.viewerStreamedPopupGuestIds.has(guest.id)
      ? null
      : this.getRendererContextForGuest(guest.id)
    if (context) {
      return { ...context, standaloneWindow: !this.pageIdByGuestId.has(guest.id) }
    }
    // Loading can start before renderer registration.
    const awaitingRegistration =
      this.policyAttachedGuestIds.has(guest.id) &&
      !this.pageIdByGuestId.has(guest.id) &&
      !this.popupOwnerByGuestId.has(guest.id) &&
      !this.offscreenGuestIds.has(guest.id) &&
      guest.getType() === 'webview'
    return awaitingRegistration ? 'awaiting-registration' : browserPagePromptStreamTarget(guest.id)
  }

  owningPageId(guestWebContentsId: number): string | null {
    return this.popupOwner(guestWebContentsId)?.browserTabId ?? null
  }

  popupOwner(guestWebContentsId: number): PopupOwnerContext | null {
    const browserTabId = this.pageIdByGuestId.get(guestWebContentsId)
    if (browserTabId) {
      return { browserTabId, rootGuestWebContentsId: guestWebContentsId }
    }
    // Custom route popups skip did-create-window; resolve ownership through their registry.
    const routeOpenerWebContentsId = resolveBrowserRouteGuestPopupOpener(guestWebContentsId)
    if (routeOpenerWebContentsId !== null) {
      const openerTabId = this.pageIdByGuestId.get(routeOpenerWebContentsId)
      return openerTabId
        ? { browserTabId: openerTabId, rootGuestWebContentsId: routeOpenerWebContentsId }
        : null
    }
    const inherited = this.popupOwnerByGuestId.get(guestWebContentsId)
    if (
      inherited &&
      this.guestIdByPageId.get(inherited.browserTabId) === inherited.rootGuestWebContentsId
    ) {
      return inherited
    }
    this.deletePopupOwner(guestWebContentsId)
    return null
  }

  isListedAsServerPage(guestWebContentsId: number): boolean {
    const rootGuestId =
      this.popupOwnerByGuestId.get(guestWebContentsId)?.rootGuestWebContentsId ?? guestWebContentsId
    return (
      this.viewerStreamedPopupGuestIds.has(guestWebContentsId) ||
      this.offscreenGuestIds.has(rootGuestId)
    )
  }

  /** The tab's page and the popups its page opened. */
  guestIdsInTab(browserTabId: string): number[] {
    const tabGuestId = this.guestIdByPageId.get(browserTabId)
    const popupIds = this.popupGuestIdsByTabId.get(browserTabId)
    if (tabGuestId === undefined) {
      return popupIds ? [...popupIds] : []
    }
    return popupIds ? [tabGuestId, ...popupIds] : [tabGuestId]
  }

  /** The registered pages of a browser tab (its workspace). */
  getPageIdsOfTab(browserTabId: string): string[] {
    return [...this.workspaceIdByPageId].flatMap(([pageId, tab]) =>
      tab === browserTabId ? [pageId] : []
    )
  }

  getManagedBrowserGuestContext(webContentsId: number): ManagedBrowserGuestContext | null {
    if (this.popupOwnerByGuestId.has(webContentsId)) {
      return null
    }
    const browserPageId = this.pageIdByGuestId.get(webContentsId) ?? null
    const offscreen = this.offscreenGuestIds.has(webContentsId)
    if (!offscreen && !this.policyAttachedGuestIds.has(webContentsId)) {
      return null
    }
    if (!offscreen) {
      const guest = webContents.fromId(webContentsId)
      if (!guest || guest.isDestroyed() || guest.getType() !== 'webview') {
        return null
      }
    }
    return {
      browserPageId,
      worktreeId: browserPageId ? (this.worktreeIdByPageId.get(browserPageId) ?? null) : null,
      sessionProfileId: browserPageId
        ? (this.sessionProfileIdByPageId.get(browserPageId) ?? null)
        : null,
      owner: offscreen ? 'offscreen' : 'desktop-webview'
    }
  }
}
