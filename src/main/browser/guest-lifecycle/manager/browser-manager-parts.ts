import type { BrowserCertificateTrustController } from '../../certificate-trust/browser-certificate-trust-controller'
import { BrowserPageInputCredit } from '../../routing/input-ownership/browser-page-input-credit'
import type { BrowserSiteDisplayController } from '../../site-settings/display/browser-site-display-controller'
import type { BuildExtensionPageContextMenu } from '../input/browser-guest-context-menu'
import { BrowserPageEvents } from '../page-activity/browser-page-events'
import { BrowserGuestEventForwarder } from './browser-guest-event-forwarder'
import type { BrowserManagerSettings } from './browser-manager-settings'
import { BrowserPageInputListeners } from './browser-page-input-listeners'
import { BrowserCapturePaintHolds } from './control/browser-capture-paint-holds'
import { BrowserPageControl } from './control/browser-page-control'
import { BrowserGuestDevTools } from './devtools/browser-guest-devtools'
import { BrowserDownloadClaims } from './downloads/browser-download-claims'
import { BrowserDownloadIntake } from './downloads/browser-download-intake'
import { BrowserPageDownloads } from './downloads/browser-page-downloads'
import { BrowserElementGrab } from './grab/browser-element-grab'
import { BrowserGuestLoadErrors } from './navigation/browser-guest-load-errors'
import { BrowserGuestNavigationPolicy } from './navigation/browser-guest-navigation-policy'
import { BrowserPendingNavigations } from './navigation/browser-pending-navigations'
import { BrowserTabUserAgents } from './navigation/browser-tab-user-agents'
import { BrowserGuestPopups } from './popups/browser-guest-popups'
import { BrowserPopupWindows } from './popups/browser-popup-windows'
import { BrowserLinkTabs } from './popups/browser-link-tabs'
import { closeDownloadOnlyLinkTab } from './popups/browser-download-only-link-tab'
import { resolveAuthorizedBrowserGuest } from './registration/browser-guest-authorization'
import { BrowserGuestDirectory } from './registration/browser-guest-directory'
import { BrowserGuestMemoryProtection } from './registration/browser-guest-memory-protection'
import { BrowserGuestPolicies } from './registration/browser-guest-policies'
import { BrowserListedPages } from './registration/browser-listed-pages'
import { BrowserGuestRetirement } from './registration/browser-guest-retirement'
import { BrowserPageRegistration } from './registration/browser-page-registration'
import { BrowserPageTeardown } from './registration/browser-page-teardown'
import { BrowserGuestStateNotices } from './rows/browser-guest-state-notices'
import { BrowserPageAudio } from './rows/browser-page-audio'
import { BrowserPageRowState } from './rows/browser-page-row-state'
import { BrowserAnnotationViewportBridge } from './viewport/browser-annotation-viewport-bridge'
import { BrowserPageViewports } from './viewport/browser-page-viewports'
import { BrowserRevertibleViewportOps } from './viewport/browser-revertible-viewport-ops'
import { BrowserScreencastPaneViewport } from './viewport/browser-screencast-pane-viewport'
import { BrowserViewportEmulation } from './viewport/browser-viewport-emulation'
import { BrowserViewportRecords } from './viewport/browser-viewport-records'
import { BrowserViewportScroll } from './viewport/browser-viewport-scroll'
import { WindowPageRows } from './window-page-rows'

/** What the app sets on the manager after it is built. */
type BrowserManagerPartsHost = {
  settings: () => BrowserManagerSettings | undefined
  shouldForwardDictationShortcut: () => boolean
  buildExtensionMenu: BuildExtensionPageContextMenu
  certificateTrust: () => BrowserCertificateTrustController | null
  siteDisplay: () => BrowserSiteDisplayController | null
}

/** Builds the parts that look after browser pages and hands each only the others it uses. */
export class BrowserManagerParts {
  private readonly certificateTrust = (): BrowserCertificateTrustController | null =>
    this.host.certificateTrust()
  private readonly siteDisplay = (): BrowserSiteDisplayController | null => this.host.siteDisplay()
  private readonly retireGuest = (guestId: number): void => this.retirement.retire(guestId)
  private readonly unregisterPage = (
    browserPageId: string,
    reason?: 'page-closed' | 'guest-destroyed'
  ): void => this.teardown.unregisterGuest(browserPageId, reason)
  readonly getAuthorizedGuest = (
    browserPageId: string,
    senderWebContentsId: number
  ): Electron.WebContents | null =>
    resolveAuthorizedBrowserGuest(
      this.guests,
      this.unregisterPage,
      browserPageId,
      senderWebContentsId
    )

  readonly guests = new BrowserGuestDirectory()
  readonly listedPages = new BrowserListedPages(this.guests)
  readonly pageEvents = new BrowserPageEvents()
  private readonly inputCredit = new BrowserPageInputCredit()
  readonly windowPageRows = new WindowPageRows()
  readonly guestEvents = new BrowserGuestEventForwarder({
    pageIdByGuestId: this.guests.pageIdByGuestId,
    policyAttachedGuestIds: this.guests.policyAttachedGuestIds,
    emitPageEvent: (browserPageId, event) => this.pageEvents.emit(browserPageId, event),
    owningPageId: (guestId) => this.guests.owningPageId(guestId),
    rendererForPage: (browserPageId) => this.guests.rendererForPage(browserPageId)
  })
  readonly loadErrors = new BrowserGuestLoadErrors(this.guestEvents)
  readonly notices = new BrowserGuestStateNotices(this.guests, this.windowPageRows)
  readonly rowState = new BrowserPageRowState(this.listedPages)
  readonly audio = new BrowserPageAudio(
    this.guests,
    this.listedPages,
    this.windowPageRows,
    this.notices
  )
  readonly memoryProtection = new BrowserGuestMemoryProtection(this.guests)
  readonly paintHolds = new BrowserCapturePaintHolds(this.guests, this.loadErrors)
  readonly control = new BrowserPageControl(
    this.guests,
    this.listedPages,
    this.inputCredit,
    this.pageEvents,
    this.notices
  )

  readonly navigations = new BrowserPendingNavigations(this.guests)
  readonly viewportScroll = new BrowserViewportScroll(this.guests)
  private readonly viewportRecords = new BrowserViewportRecords(
    this.guests,
    this.viewportScroll,
    (guestId) => this.userAgents.noteViewportApplied(guestId)
  )
  readonly userAgents = new BrowserTabUserAgents(
    this.guests,
    this.navigations,
    this.viewportRecords
  )
  private readonly viewportEmulation = new BrowserViewportEmulation(
    this.guests,
    this.viewportRecords,
    this.userAgents,
    this.navigations,
    this.memoryProtection,
    this.unregisterPage
  )
  private readonly viewportOps = new BrowserRevertibleViewportOps(
    this.guests,
    this.viewportRecords,
    this.viewportEmulation
  )
  readonly viewports = new BrowserPageViewports(
    this.guests,
    this.viewportRecords,
    this.viewportEmulation,
    this.viewportOps,
    this.userAgents
  )
  readonly screencastViewport = new BrowserScreencastPaneViewport(
    this.guests,
    this.viewportRecords,
    this.viewportEmulation
  )
  readonly annotationBridge = new BrowserAnnotationViewportBridge()

  readonly devTools = new BrowserGuestDevTools({
    guestIdByPageId: this.guests.guestIdByPageId,
    offscreenGuestIds: this.guests.offscreenGuestIds,
    rendererForPage: (browserPageId) => this.guests.rendererForPage(browserPageId),
    unregisterPage: this.unregisterPage
  })
  readonly downloads = new BrowserPageDownloads({
    guestIdByPageId: this.guests.guestIdByPageId,
    rendererIdByPageId: this.guests.rendererIdByPageId,
    forgetRenderer: (browserPageId) => this.guests.forgetRenderer(browserPageId),
    closeDownloadOnlyTab: (browserPageId, download) =>
      closeDownloadOnlyLinkTab(this, browserPageId, download),
    emitPageEvent: (browserPageId, event) => this.pageEvents.emit(browserPageId, event),
    rendererForPage: (pageId, owner) => this.guests.rendererForPage(pageId, owner)
  })
  readonly downloadClaims = new BrowserDownloadClaims((guestId) => this.guests.popupOwner(guestId))
  readonly downloadIntake = new BrowserDownloadIntake(
    {
      guestIdByPageId: this.guests.guestIdByPageId,
      popupOwnerContext: (guestId) => this.guests.popupOwner(guestId)
    },
    this.downloadClaims,
    this.downloads
  )

  readonly grab = new BrowserElementGrab({
    getAuthorizedGuest: this.getAuthorizedGuest,
    holdPaintForCapture: (guestId) => this.paintHolds.holdPaintForCapture(guestId),
    onGrabSettled: (browserPageId, guest) => {
      if (this.guests.guestIdByPageId.get(browserPageId) === guest.id) {
        this.memoryProtection.invalidate(guest)
      }
    }
  })
  private readonly inputListeners = new BrowserPageInputListeners({
    rendererIdByPageId: this.guests.rendererIdByPageId,
    worktreeIdByPageId: this.guests.worktreeIdByPageId,
    workspaceIdByPageId: this.guests.workspaceIdByPageId,
    settings: () => this.host.settings(),
    floatingWorkspaceShortcutsActive: () =>
      this.host.settings()?.floatingWorkspaceShortcutsActive === true,
    buildExtensionMenu: (guest, params) => this.host.buildExtensionMenu(guest, params),
    shouldForwardDictationShortcut: () => this.host.shouldForwardDictationShortcut(),
    rendererForPage: (browserPageId) => this.guests.rendererForPage(browserPageId),
    authorizedGuest: this.getAuthorizedGuest,
    hasActiveGrabOp: (browserPageId) => this.grab.hasActiveGrabOp(browserPageId),
    isViewportPresetActive: (browserPageId, guestWebContentsId) =>
      this.viewportRecords.isViewportPresetActive(browserPageId, guestWebContentsId),
    canViewportScroll: (browserPageId, mouse) =>
      this.viewportScroll.canViewportScroll(browserPageId, mouse),
    recordViewportScrollDelta: (browserPageId, deltaX, deltaY) =>
      this.viewportScroll.recordViewportScrollDelta(browserPageId, deltaX, deltaY)
  })

  readonly linkTabs = new BrowserLinkTabs(this.guests, this.inputCredit, this.pageEvents)
  readonly popupWindows = new BrowserPopupWindows({
    guests: this.guests,
    attachGuestPolicies: (guest, owner) => this.policies.attachGuestPolicies(guest, owner),
    control: this.control,
    inputCredit: this.inputCredit,
    guestEvents: this.guestEvents,
    pageEvents: this.pageEvents,
    notices: this.notices
  })
  readonly popups = new BrowserGuestPopups({
    guests: this.guests,
    popupWindows: this.popupWindows,
    linkTabs: this.linkTabs,
    control: this.control,
    downloadClaims: this.downloadClaims,
    guestEvents: this.guestEvents
  })
  private readonly navigationPolicy = new BrowserGuestNavigationPolicy({
    guests: this.guests,
    navigations: this.navigations,
    userAgents: this.userAgents,
    loadErrors: this.loadErrors,
    rowState: this.rowState,
    notices: this.notices,
    guestEvents: this.guestEvents,
    control: this.control,
    popups: this.popups,
    certificateTrust: this.certificateTrust,
    siteDisplay: this.siteDisplay,
    unregisterPage: this.unregisterPage,
    retireGuest: this.retireGuest
  })
  readonly policies = new BrowserGuestPolicies({
    guests: this.guests,
    settings: () => this.host.settings(),
    certificateTrust: this.certificateTrust,
    popups: this.popups,
    navigationPolicy: this.navigationPolicy,
    navigations: this.navigations,
    loadErrors: this.loadErrors,
    userAgents: this.userAgents,
    records: this.viewportRecords,
    memory: this.memoryProtection,
    audio: this.audio,
    guestEvents: this.guestEvents,
    devTools: this.devTools,
    hasActiveGrabOp: (browserPageId) => this.grab.hasActiveGrabOp(browserPageId),
    retireGuest: this.retireGuest
  })
  private readonly retirement = new BrowserGuestRetirement({
    guests: this.guests,
    policies: this.policies,
    control: this.control,
    popups: this.popups,
    userAgents: this.userAgents,
    navigations: this.navigations,
    loadErrors: this.loadErrors,
    rowState: this.rowState,
    guestEvents: this.guestEvents,
    memory: this.memoryProtection,
    downloads: this.downloads,
    certificateTrust: this.certificateTrust,
    siteDisplay: this.siteDisplay
  })
  readonly registration = new BrowserPageRegistration({
    guests: this.guests,
    policies: this.policies,
    retirement: this.retirement,
    inputListeners: this.inputListeners,
    grab: this.grab,
    records: this.viewportRecords,
    viewports: this.viewports,
    audio: this.audio,
    memory: this.memoryProtection,
    guestEvents: this.guestEvents,
    downloads: this.downloads,
    windowPageRows: this.windowPageRows,
    certificateTrust: this.certificateTrust,
    siteDisplay: this.siteDisplay
  })
  readonly teardown = new BrowserPageTeardown({
    guests: this.guests,
    policies: this.policies,
    retirement: this.retirement,
    inputListeners: this.inputListeners,
    grab: this.grab,
    control: this.control,
    popups: this.popups,
    records: this.viewportRecords,
    emulation: this.viewportEmulation,
    annotationBridge: this.annotationBridge,
    userAgents: this.userAgents,
    navigations: this.navigations,
    loadErrors: this.loadErrors,
    rowState: this.rowState,
    audio: this.audio,
    guestEvents: this.guestEvents,
    downloads: this.downloads,
    windowPageRows: this.windowPageRows
  })

  constructor(private readonly host: BrowserManagerPartsHost) {}
}
