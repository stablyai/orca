import { webContents } from 'electron'
import type {
  BrowserCertificateFailure,
  BrowserLoadError
} from '../../../../shared/browser/workspaces/browser-workspace-types'
import type { ManagedBrowserGuestContext } from '../../certificate-trust/browser-certificate-challenge'
import { redactKagiSessionToken } from '../../../../shared/browser/navigation/browser-url'
import { safeOrigin } from '../browser-event-origin'
import type { BrowserPopupPage } from '../popups/browser-popup-ownership'
import { BrowserManagerRegistration } from './registration/browser-manager-registration'
import {
  isBrowserRouteGuestPopup,
  listBrowserRouteGuestPopups
} from '../../routing/guest-authority/browser-route-guest-popup-ownership'
import { browserPopupPageId, browserPopupPageWebContentsId } from '../popups/browser-popup-page-id'
import { readGuestNavigationState } from '../navigation/browser-guest-navigation-state'
import type { RuntimeMobileSessionBrowserTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'

export type BrowserTabLiveRowFields = Required<
  Pick<RuntimeMobileSessionBrowserTab, 'faviconUrl' | 'certificateFailure'>
> &
  Pick<RuntimeMobileSessionBrowserTab, 'audible' | 'audioMuted' | 'agentDriving'>

export abstract class BrowserManagerQueries extends BrowserManagerRegistration {
  private windowPageRowChangedListener: ((worktreeId: string) => void) | null = null

  /** A window page's sound, icon, certificate error or agent mark changed: main-written rows take it. */
  setWindowPageRowChangedListener(listener: ((worktreeId: string) => void) | null): void {
    this.windowPageRowChangedListener = listener
  }

  isGuestMemoryProtected(browserPageId: string): boolean {
    const guestId = this.webContentsIdByTabId.get(browserPageId)
    if (
      guestId === undefined ||
      this.hasActiveGrabOp(browserPageId) ||
      this.isAgentUsingPage(browserPageId)
    ) {
      return true
    }
    for (const download of this.downloadsById.values()) {
      if (download.browserTabId === browserPageId && !download.terminalEvent) {
        return true
      }
    }
    for (const holds of this.capturePaintHolds.values()) {
      if (holds.has(browserPageId)) {
        return true
      }
    }
    return this.getPopupPages().some((popup) => popup.openerBrowserPageId === browserPageId)
  }

  getGuestWebContentsId(browserTabId: string): number | null {
    return this.webContentsIdByTabId.get(browserTabId) ?? null
  }

  getWebContentsIdByTabId(): Map<string, number> {
    return this.webContentsIdByTabId
  }

  getTabIdForWebContentsId(webContentsId: number): string | null {
    return this.tabIdByWebContentsId.get(webContentsId) ?? null
  }

  /** The browser workspace (outer tab) a registered page belongs to. */
  getWorkspaceIdForPage(browserPageId: string): string | null {
    return this.workspaceIdByPageId.get(browserPageId) ?? null
  }

  /** Includes popups owned by the page. */
  getOwningTabIdForGuestWebContentsId(guestWebContentsId: number): string | null {
    return this.resolveBrowserTabIdForGuestWebContentsId(guestWebContentsId)
  }

  /** A popup page belongs to its opener tab, sharing its workspace and profile. */
  getOwningTabIdForPage(browserPageId: string): string {
    const popupWebContentsId = this.resolvePopupPageWebContentsId(browserPageId)
    const ownerTabId =
      popupWebContentsId === null
        ? null
        : this.resolveBrowserTabIdForGuestWebContentsId(popupWebContentsId)
    return ownerTabId ?? browserPageId
  }

  // A tab created with a popup-shaped id keeps it; the popup goes unlisted rather than shadow it.
  private resolvePopupPageWebContentsId(browserPageId: string): number | null {
    const webContentsId = browserPopupPageWebContentsId(browserPageId)
    return webContentsId !== null &&
      !this.webContentsIdByTabId.has(browserPageId) &&
      (this.popupOwnerContextByGuestId.has(webContentsId) ||
        isBrowserRouteGuestPopup(webContentsId))
      ? webContentsId
      : null
  }

  /** A tab's guest, or a popup's window listed as a page beside it. */
  private pageWebContentsId(browserPageId: string): number | undefined {
    return (
      this.webContentsIdByTabId.get(browserPageId) ??
      this.resolvePopupPageWebContentsId(browserPageId) ??
      undefined
    )
  }

  getWorktreeIdForTab(browserTabId: string): string | undefined {
    return this.worktreeIdByTabId.get(this.getOwningTabIdForPage(browserTabId))
  }

  /** The workspace of a page an agent is driving whose guest lives in `sess` (null when unknown). */
  findAgentPageInSession(sess: Electron.Session): { worktreeId: string | null } | null {
    for (const browserPageId of this.agentActivity.activePageIds()) {
      const guestId =
        this.resolvePopupPageWebContentsId(browserPageId) ??
        this.webContentsIdByTabId.get(browserPageId)
      const guest = guestId === undefined ? undefined : webContents.fromId(guestId)
      if (guest && !guest.isDestroyed() && guest.session === sess) {
        return { worktreeId: this.getWorktreeIdForTab(browserPageId) ?? null }
      }
    }
    return null
  }

  getSessionProfileIdForTab(browserTabId: string): string | null {
    return this.sessionProfileIdByPageId.get(this.getOwningTabIdForPage(browserTabId)) ?? null
  }

  /** Native popups (OAuth, payment) keep their opener, so agents reach them as pages beside their tab. */
  getPopupPages(): BrowserPopupPage[] {
    const popupWebContentsIds = new Set([
      ...this.popupOwnerContextByGuestId.keys(),
      ...listBrowserRouteGuestPopups()
    ])
    const pages: BrowserPopupPage[] = []
    for (const webContentsId of popupWebContentsIds) {
      const browserPageId = browserPopupPageId(webContentsId)
      const openerBrowserPageId = this.resolveBrowserTabIdForGuestWebContentsId(webContentsId)
      const popup = webContents.fromId(webContentsId)
      if (
        openerBrowserPageId &&
        !this.webContentsIdByTabId.has(browserPageId) &&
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

  getBrowserPageLoadError(browserPageId: string): BrowserLoadError | null {
    const webContentsId = this.pageWebContentsId(browserPageId)
    return webContentsId === undefined
      ? null
      : (this.loadErrorsByGuestId.get(webContentsId) ?? null)
  }

  getBrowserPageRemoteTabFaviconUrl(browserPageId: string): string | null {
    const webContentsId = this.pageWebContentsId(browserPageId)
    return webContentsId === undefined
      ? null
      : (this.remoteTabFaviconUrlByGuestId.get(webContentsId) ?? null)
  }

  getBrowserPageNavigationState(
    browserPageId: string
  ): { loading: boolean; canGoBack: boolean; canGoForward: boolean } | null {
    const webContentsId = this.pageWebContentsId(browserPageId)
    const guest = webContentsId === undefined ? undefined : webContents.fromId(webContentsId)
    if (!guest || guest.isDestroyed()) {
      return null
    }
    return { loading: guest.isLoadingMainFrame(), ...readGuestNavigationState(guest) }
  }

  /** Session rows carry sound flags only when set, so silent pages and older readers see none. */
  getBrowserPageAudioRowFields(browserPageId: string): { audible?: true; audioMuted?: true } {
    const webContentsId = this.pageWebContentsId(browserPageId)
    const guest = webContentsId === undefined ? undefined : webContents.fromId(webContentsId)
    if (!guest || guest.isDestroyed()) {
      // A page freed for memory keeps its tab and the mute it wakes with.
      return this.mutedOffscreenPageIds.has(browserPageId) ? { audioMuted: true } : {}
    }
    return {
      ...(guest.isCurrentlyAudible() ? { audible: true as const } : {}),
      ...(guest.isAudioMuted() ? { audioMuted: true as const } : {})
    }
  }

  /** A browser tab's live session-row fields from the guests of its pages: the shown page's icon and
   *  certificate error; sound and the agent mark when any of its pages has them, as its tab strip shows. */
  getBrowserTabLiveRowFields(
    browserTabId: string,
    shownPageId: string | null
  ): BrowserTabLiveRowFields {
    const pageIds = new Set(shownPageId ? [shownPageId] : [])
    for (const [pageId, workspaceId] of this.workspaceIdByPageId) {
      if (workspaceId === browserTabId) {
        pageIds.add(pageId)
      }
    }
    const pages = [...pageIds]
    const audio = pages.map((pageId) => this.getBrowserPageAudioRowFields(pageId))
    return {
      faviconUrl: shownPageId ? this.getBrowserPageRemoteTabFaviconUrl(shownPageId) : null,
      certificateFailure: shownPageId ? this.getBrowserPageCertificateFailure(shownPageId) : null,
      ...(audio.some((fields) => fields.audible) ? { audible: true as const } : {}),
      ...(audio.some((fields) => fields.audioMuted) ? { audioMuted: true as const } : {}),
      ...(pages.some((pageId) => this.isAgentUsingPage(pageId))
        ? { agentDriving: true as const }
        : {})
    }
  }

  getBrowserPageCertificateFailure(browserPageId: string): BrowserCertificateFailure | null {
    return this.certificateTrustController?.getFailure(browserPageId) ?? null
  }

  getManagedBrowserGuestContext(webContentsId: number): ManagedBrowserGuestContext | null {
    if (this.popupOwnerContextByGuestId.has(webContentsId)) {
      return null
    }
    const browserPageId = this.tabIdByWebContentsId.get(webContentsId) ?? null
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
      worktreeId: browserPageId ? (this.worktreeIdByTabId.get(browserPageId) ?? null) : null,
      sessionProfileId: browserPageId
        ? (this.sessionProfileIdByPageId.get(browserPageId) ?? null)
        : null,
      owner: offscreen ? 'offscreen' : 'desktop-webview'
    }
  }

  // Redact Kagi tokens on every load-error path, including certificate failures.
  protected buildLoadError(code: number, description: string, rawUrl: string): BrowserLoadError {
    return {
      code,
      description,
      validatedUrl: redactKagiSessionToken(rawUrl)
    }
  }

  notifyCertificateFailureChanged(
    webContentsId: number,
    failure: BrowserCertificateFailure | null,
    navigationUrl?: string
  ): void {
    if (failure && navigationUrl) {
      const loadError = this.buildLoadError(failure.errorCode ?? -1, failure.error, navigationUrl)
      this.loadErrorsByGuestId.set(webContentsId, loadError)
      this.forwardOrQueueGuestLoadFailure(webContentsId, loadError)
    }
    const browserPageId = this.tabIdByWebContentsId.get(webContentsId)
    if (!browserPageId) {
      return
    }
    this.notifyBrowserGuestStateChanged(webContentsId)
    if (this.offscreenGuestIds.has(webContentsId)) {
      return
    }
    const renderer = this.resolveRendererForBrowserTab(browserPageId)
    renderer?.send('browser:certificate-failure-changed', { browserPageId, failure })
  }

  protected notifyBrowserGuestStateChanged(webContentsId: number): void {
    this.offscreenGuestStateNotices.cancel(String(webContentsId))
    const browserPageId = this.resolveBrowserTabIdForGuestWebContentsId(webContentsId)
    const worktreeId = browserPageId ? this.worktreeIdByTabId.get(browserPageId) : null
    if (!worktreeId) {
      return
    }
    if (this.isListedAsServerPage(webContentsId)) {
      this.notifyWorktreeBrowserGuestStateChanged(worktreeId)
      return
    }
    try {
      this.windowPageRowChangedListener?.(worktreeId)
    } catch (error) {
      console.error('[browser-manager] windowPageRowChanged listener failed', error)
    }
  }

  notifyPermissionDenied(args: {
    guestWebContentsId: number
    permission: string
    rawUrl: string
  }): void {
    this.forwardOrQueuePermissionDenied(args.guestWebContentsId, {
      permission: args.permission,
      origin: safeOrigin(args.rawUrl)
    })
  }
}
