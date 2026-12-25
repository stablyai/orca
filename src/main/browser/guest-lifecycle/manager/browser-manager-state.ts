import { BrowserGrabSessionController } from '../../element-grab/browser-grab-session-controller'
import type { BrowserCertificateTrustController } from '../../certificate-trust/browser-certificate-trust-controller'
import type { BrowserSiteDisplayController } from '../../site-settings/display/browser-site-display-controller'
import { createPageInitiatedTabBudget } from '../popups/browser-page-initiated-tab-budget'
import type { PageInitiatedTabBudget } from '../popups/browser-page-initiated-tab-budget'
import type { KeybindingOverrides } from '../../../../shared/keybindings/types'
import type { BrowserLoadError } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { resolveBrowserRouteGuestPopupOpener } from '../../routing/guest-authority/browser-route-guest-popup-ownership'
import type { BrowserPageEvents } from '../page-activity/browser-page-events'
import { BrowserGuestEventForwarder } from './browser-guest-event-forwarder'
import { BrowserDownloadClaims } from './downloads/browser-download-claims'
import { BrowserDownloadIntake } from './downloads/browser-download-intake'
import { BrowserPageDownloads } from './downloads/browser-page-downloads'
import type { BrowserPagePromptTarget } from '../prompts/browser-page-prompts'
import { browserPagePromptStreamTarget } from '../prompts/browser-page-prompt-viewers'
import type { CdpUserAgentOverrideState } from './navigation/browser-user-agent-override-state'
import type { PendingMainFrameNavigation } from './navigation/browser-main-frame-navigation'
import type { BrowserGuestPolicy } from './registration/browser-guest-policy-profile'
import type { PopupOwnerContext } from '../popups/browser-popup-ownership'
import type { BrowserGrabCancelReason } from '../../../../shared/browser/element-grab/browser-grab-types'
import { BrowserManagerViewportScrollState } from './viewport/browser-manager-viewport-scroll-state'
import { BrowserGuestDevTools } from './devtools/browser-guest-devtools'
import { createKeyedTrailingEdgeCoalescer } from '../../../runtime/client/events/keyed-trailing-edge-coalescer'

export type BrowserManagerSettings = {
  keybindings?: KeybindingOverrides
  mobileEmulatorEnabled?: boolean
  /** Absent = inactive, so guests never claim the floating chords by default. */
  floatingWorkspaceShortcutsActive?: boolean
}

/** A link a headless serve page asked to open as an Orca tab beside it. */
export type OffscreenBrowserTabOpenRequest = {
  worktreeId: string
  profileId: string | null
  url: string
  activate: boolean
  /** The paired client whose click or key press opened it, if one did. */
  pairedDeviceId: string | null
  httpReferrer?: Electron.Referrer
}

export abstract class BrowserManagerState extends BrowserManagerViewportScrollState {
  abstract invalidateGuestMemoryProtection(guest: Electron.WebContents): void

  protected abstract attachGuestPolicies(
    guest: Electron.WebContents,
    inheritedOwnerContext?: PopupOwnerContext | null,
    policy?: BrowserGuestPolicy
  ): void

  protected abstract cleanupGuestPolicyAttachment(guestWebContentsId: number): void
  protected abstract notifyBrowserGuestStateChanged(webContentsId: number): void
  protected abstract buildLoadError(
    code: number,
    description: string,
    rawUrl: string
  ): BrowserLoadError
  protected abstract cancelGrabOp(browserTabId: string, reason: BrowserGrabCancelReason): void
  protected abstract hasActiveGrabOp(browserTabId: string): boolean
  protected abstract unregisterGuest(
    browserTabId: string,
    reason?: 'page-closed' | 'guest-destroyed'
  ): void
  protected abstract openLinkInOrcaTab(
    browserTabId: string,
    rawUrl: string,
    activate?: boolean,
    agentOpened?: boolean,
    httpReferrer?: Electron.Referrer
  ): boolean
  protected abstract allowsNamedTabPopup(guestId: number, browserTabId: string): boolean

  protected abstract readonly pageEvents: Pick<BrowserPageEvents, 'emit'>

  protected settingsResolver: (() => BrowserManagerSettings) | null = null
  protected readonly webContentsIdByTabId = new Map<string, number>()
  protected readonly tabIdByWebContentsId = new Map<number, string>()
  protected readonly popupOwnerContextByGuestId = new Map<number, PopupOwnerContext>()
  // A popup chain shares its root opener quota.
  protected readonly pageInitiatedTabBudgetByRootGuestId = new Map<number, PageInitiatedTabBudget>()
  // Capture activates by workspace ID while guests are keyed by page ID.
  protected readonly workspaceIdByPageId = new Map<string, string>()
  protected readonly sessionProfileIdByPageId = new Map<string, string | null>()
  // Serialize viewport changes so rapid toggles cannot interleave CDP commands.
  protected readonly viewportOpsByTabId = new Map<string, Promise<unknown>>()
  // Track pending and confirmed CDP identities without treating failed writes as installed.
  protected readonly cdpUserAgentOverrideStateByGuestId = new Map<
    number,
    CdpUserAgentOverrideState
  >()
  // getURL() names the outgoing page until commit; retain the in-flight target separately.
  protected readonly pendingNavigationByGuestId = new Map<number, PendingMainFrameNavigation>()
  protected readonly annotationViewportBridgeOpsByTabId = new Map<string, Promise<unknown>>()
  protected readonly worktreeIdByTabId = new Map<string, string>()
  protected readonly policyAttachedGuestIds = new Set<number>()
  // Guests an agent command targeted since the desktop user last gave them input.
  protected readonly agentLedGuestIds = new Set<number>()
  protected readonly offscreenGuestIds = new Set<number>()
  // Popups opened by a paired viewer on a desktop-hosted streamed page stay hidden here and stream as tabs.
  protected readonly viewerStreamedPopupGuestIds = new Set<number>()
  readonly devTools = new BrowserGuestDevTools({
    guestIdByPageId: this.webContentsIdByTabId,
    offscreenGuestIds: this.offscreenGuestIds,
    rendererForPage: (browserPageId) => this.resolveRendererForBrowserTab(browserPageId),
    unregisterPage: (browserPageId) => this.unregisterGuest(browserPageId)
  })
  protected readonly policyCleanupByGuestId = new Map<number, () => void>()
  protected readonly loadErrorsByGuestId = new Map<number, BrowserLoadError>()
  // Restore the optimistically hidden error if navigation aborts.
  protected readonly clearedLoadErrorsByGuestId = new Map<number, BrowserLoadError>()
  protected readonly httpStatusByGuestId = new Map<number, { status: number; pathKey: string }>()
  // Offscreen pages have no renderer to hold their icon for session-tab rows.
  /** Null once a guest is known to show no icon; absent until it says. */
  protected readonly remoteTabFaviconUrlByGuestId = new Map<number, string | null>()
  // A viewer's mute outlives the page's guest, as a desktop tab re-mutes each new guest.
  protected readonly mutedOffscreenPageIds = new Set<string>()
  protected browserGuestStateChangedListener: ((worktreeId: string) => void) | null = null
  // Title and spinner churn on offscreen pages publishes at most about once a second.
  protected readonly offscreenGuestStateNotices = createKeyedTrailingEdgeCoalescer(
    (webContentsId) => this.notifyBrowserGuestStateChanged(Number(webContentsId)),
    { flushMs: 250, maxWaitMs: 1000 }
  )
  protected offscreenTabOpener: ((request: OffscreenBrowserTabOpenRequest) => void) | null = null
  protected certificateTrustController: BrowserCertificateTrustController | null = null
  protected siteDisplayController: BrowserSiteDisplayController | null = null
  protected shouldForwardDictationShortcut: (() => boolean) | null = null
  protected readonly guestEvents = new BrowserGuestEventForwarder({
    pageIdByGuestId: this.tabIdByWebContentsId,
    policyAttachedGuestIds: this.policyAttachedGuestIds,
    emitPageEvent: (browserPageId, event) => this.pageEvents.emit(browserPageId, event),
    owningPageId: (guestId) => this.resolveBrowserTabIdForGuestWebContentsId(guestId),
    rendererForPage: (browserPageId) => this.resolveRendererForBrowserTab(browserPageId)
  })
  readonly downloads = new BrowserPageDownloads({
    guestIdByPageId: this.webContentsIdByTabId,
    rendererIdByPageId: this.rendererWebContentsIdByTabId,
    emitPageEvent: (browserPageId, event) => this.pageEvents.emit(browserPageId, event),
    rendererForPage: (browserPageId) => this.resolveRendererForBrowserTab(browserPageId)
  })
  readonly downloadClaims = new BrowserDownloadClaims((guestId) =>
    this.resolvePopupOwnerContext(guestId)
  )
  readonly downloadIntake = new BrowserDownloadIntake(
    {
      guestIdByPageId: this.webContentsIdByTabId,
      popupOwnerContext: (guestId) => this.resolvePopupOwnerContext(guestId)
    },
    this.downloadClaims,
    this.downloads
  )
  protected readonly grabSessionController = new BrowserGrabSessionController((pageId, guest) => {
    if (this.webContentsIdByTabId.get(pageId) === guest.id) {
      this.invalidateGuestMemoryProtection(guest)
    }
  })

  setDictationShortcutForwardingPredicate(predicate: (() => boolean) | null): void {
    this.shouldForwardDictationShortcut = predicate
  }

  setBrowserGuestStateChangedListener(listener: ((worktreeId: string) => void) | null): void {
    this.browserGuestStateChangedListener = listener
  }

  setOffscreenTabOpener(opener: ((request: OffscreenBrowserTabOpenRequest) => void) | null): void {
    this.offscreenTabOpener = opener
  }

  setCertificateTrustController(controller: BrowserCertificateTrustController): void {
    this.certificateTrustController = controller
  }

  setSiteDisplayController(controller: BrowserSiteDisplayController): void {
    this.siteDisplayController = controller
  }

  /** Site zoom and color scheme for hosted pages, which have no renderer IPC of their own. */
  getSiteDisplayController(): BrowserSiteDisplayController | null {
    return this.siteDisplayController
  }

  installCertificateRequestGuard(session: Electron.Session): void {
    this.certificateTrustController?.installSessionRequestGuard(session)
  }

  removeCertificateRequestGuard(session: Electron.Session): void {
    this.certificateTrustController?.removeSessionRequestGuard(session)
  }

  /** Orca's shortcut overrides; extension commands yield to every Orca shortcut. */
  getKeybindingOverrides(): KeybindingOverrides | undefined {
    return this.settingsResolver?.().keybindings
  }

  setSettingsResolver(resolver: () => BrowserManagerSettings): void {
    this.settingsResolver = resolver
  }

  // Detaching clears UA and device metrics; invalidate both cached records.
  protected trackDebuggerDetachForCdpOverrides(guest: Electron.WebContents): () => void {
    const onDetach = (): void => {
      this.cdpUserAgentOverrideStateByGuestId.delete(guest.id)
      const browserTabId = this.tabIdByWebContentsId.get(guest.id)
      if (browserTabId) {
        this.recordDetachedViewport(browserTabId, guest)
      }
      this.invalidateGuestMemoryProtection(guest)
    }
    try {
      guest.debugger.on('detach', onDetach)
    } catch {
      /* debugger may be unavailable */
    }
    return () => {
      try {
        guest.debugger.off('detach', onDetach)
      } catch {
        /* guest may already be destroyed */
      }
    }
  }

  getRendererContextForGuest(
    guestWebContentsId: number
  ): { browserPageId: string; renderer: Electron.WebContents } | null {
    const browserPageId = this.resolveBrowserTabIdForGuestWebContentsId(guestWebContentsId)
    const renderer = browserPageId ? this.resolveRendererForBrowserTab(browserPageId) : null
    return browserPageId && renderer ? { browserPageId, renderer } : null
  }

  resolvePagePromptTarget(guest: Electron.WebContents): BrowserPagePromptTarget | null {
    // Hidden viewer-streamed popups must route prompts to the stream, never the host window.
    const context = this.viewerStreamedPopupGuestIds.has(guest.id)
      ? null
      : this.getRendererContextForGuest(guest.id)
    if (context) {
      return { ...context, standaloneWindow: !this.tabIdByWebContentsId.has(guest.id) }
    }
    // Loading can start before renderer registration.
    const awaitingRegistration =
      this.policyAttachedGuestIds.has(guest.id) &&
      !this.tabIdByWebContentsId.has(guest.id) &&
      !this.popupOwnerContextByGuestId.has(guest.id) &&
      !this.offscreenGuestIds.has(guest.id) &&
      guest.getType() === 'webview'
    return awaitingRegistration ? 'awaiting-registration' : browserPagePromptStreamTarget(guest.id)
  }

  protected resolveBrowserTabIdForGuestWebContentsId(guestWebContentsId: number): string | null {
    return this.resolvePopupOwnerContext(guestWebContentsId)?.browserTabId ?? null
  }

  protected resolvePopupOwnerContext(guestWebContentsId: number): PopupOwnerContext | null {
    const browserTabId = this.tabIdByWebContentsId.get(guestWebContentsId)
    if (browserTabId) {
      return { browserTabId, rootGuestWebContentsId: guestWebContentsId }
    }
    // Custom route popups skip did-create-window; resolve ownership through their registry.
    const routeOpenerWebContentsId = resolveBrowserRouteGuestPopupOpener(guestWebContentsId)
    if (routeOpenerWebContentsId !== null) {
      const openerTabId = this.tabIdByWebContentsId.get(routeOpenerWebContentsId)
      return openerTabId
        ? { browserTabId: openerTabId, rootGuestWebContentsId: routeOpenerWebContentsId }
        : null
    }
    const inherited = this.popupOwnerContextByGuestId.get(guestWebContentsId)
    if (
      inherited &&
      this.webContentsIdByTabId.get(inherited.browserTabId) === inherited.rootGuestWebContentsId
    ) {
      return inherited
    }
    this.popupOwnerContextByGuestId.delete(guestWebContentsId)
    return null
  }

  protected tryConsumePageInitiatedTab(rootId: number): boolean {
    const map = this.pageInitiatedTabBudgetByRootGuestId
    const budget = map.get(rootId) ?? createPageInitiatedTabBudget()
    map.set(rootId, budget)
    return budget.tryConsume(Date.now())
  }
}
