import { webContents } from 'electron'
import type {
  BrowserCertificateFailure,
  BrowserLoadError
} from '../../../../shared/browser/workspaces/browser-workspace-types'
import type { KeybindingOverrides } from '../../../../shared/keybindings/types'
import type { ManagedBrowserGuestContext } from '../../certificate-trust/browser-certificate-challenge'
import { BrowserCertificateTrustController } from '../../certificate-trust/browser-certificate-trust-controller'
import { setLoadedBrowserManager } from '../../loaded-browser-singletons'
import type { BrowserSiteDisplayController } from '../../site-settings/display/browser-site-display-controller'
import { safeOrigin } from '../browser-event-origin'
import type { BuildExtensionPageContextMenu } from '../input/browser-guest-context-menu'
import type { BrowserPopupPage } from '../popups/browser-popup-ownership'
import type { BrowserPagePromptTarget } from '../prompts/browser-page-prompts'
import { BrowserManagerParts } from './browser-manager-parts'
import type { BrowserManagerSettings } from './browser-manager-settings'

type Parts = BrowserManagerParts

/** The browser pages this process hosts: their public face, over the parts that look after each guest. */
export class BrowserManager {
  private settingsResolver: (() => BrowserManagerSettings) | null = null
  private shouldForwardDictationShortcut: (() => boolean) | null = null
  private certificateTrustController: BrowserCertificateTrustController | null = null
  private siteDisplayController: BrowserSiteDisplayController | null = null
  private extensionMenuBuilder: BuildExtensionPageContextMenu | null = null

  private readonly parts = new BrowserManagerParts({
    settings: () => this.settingsResolver?.(),
    shouldForwardDictationShortcut: () => this.shouldForwardDictationShortcut?.() ?? false,
    buildExtensionMenu: (guest, params) => this.extensionMenuBuilder?.(guest, params) ?? null,
    certificateTrust: () => this.certificateTrustController,
    siteDisplay: () => this.siteDisplayController
  })
  // Operations callers use in families are fields; each narrowed one hides what only other parts call.
  readonly control: Omit<
    Parts['control'],
    'endAgentOnPage' | 'forgetAgentLeads' | 'inheritAgentLead'
  > = this.parts.control
  readonly devTools = this.parts.devTools
  readonly downloads = this.parts.downloads
  readonly downloadClaims = this.parts.downloadClaims
  readonly downloadIntake = this.parts.downloadIntake
  readonly grab: Omit<Parts['grab'], 'cancelAllGrabOps'> = this.parts.grab
  readonly paintHolds = this.parts.paintHolds
  readonly rowState: Pick<
    Parts['rowState'],
    | 'getBrowserPageHttpStatus'
    | 'getBrowserPageNavigationState'
    | 'getBrowserPageRemoteTabFaviconUrl'
    | 'readGuestTabFavicon'
    | 'setHostedPageReadFavicon'
  > = this.parts.rowState
  readonly viewports: Omit<Parts['viewports'], 'reapplyViewportSoon'> = this.parts.viewports
  readonly windowPageRows = this.parts.windowPageRows

  setSettingsResolver(resolver: () => BrowserManagerSettings): void {
    this.settingsResolver = resolver
  }

  /** Orca's shortcut overrides; extension commands yield to every Orca shortcut. */
  getKeybindingOverrides(): KeybindingOverrides | undefined {
    return this.settingsResolver?.().keybindings
  }

  getFloatingWorkspaceShortcutsActive(): boolean {
    return this.settingsResolver?.().floatingWorkspaceShortcutsActive === true
  }

  setDictationShortcutForwardingPredicate(predicate: (() => boolean) | null): void {
    this.shouldForwardDictationShortcut = predicate
  }

  /** Extensions depend on this manager, so the browser hub hands their page menu in. */
  setExtensionMenuBuilder(builder: BuildExtensionPageContextMenu): void {
    this.extensionMenuBuilder = builder
  }

  setCertificateTrustController(controller: BrowserCertificateTrustController): void {
    this.certificateTrustController = controller
  }

  installCertificateRequestGuard(session: Electron.Session): void {
    this.certificateTrustController?.installSessionRequestGuard(session)
  }

  removeCertificateRequestGuard(session: Electron.Session): void {
    this.certificateTrustController?.removeSessionRequestGuard(session)
  }

  getBrowserPageCertificateFailure(browserPageId: string): BrowserCertificateFailure | null {
    return this.certificateTrustController?.getFailure(browserPageId) ?? null
  }

  notifyCertificateFailureChanged(
    webContentsId: number,
    failure: BrowserCertificateFailure | null,
    navigationUrl?: string
  ): void {
    const { guests, loadErrors, notices } = this.parts
    if (failure && navigationUrl) {
      loadErrors.report(webContentsId, failure.errorCode ?? -1, failure.error, navigationUrl)
    }
    const browserPageId = guests.pageIdByGuestId.get(webContentsId)
    if (!browserPageId) {
      return
    }
    notices.guestChanged(webContentsId)
    if (guests.offscreenGuestIds.has(webContentsId)) {
      return
    }
    const renderer = guests.rendererForPage(browserPageId)
    renderer?.send('browser:certificate-failure-changed', { browserPageId, failure })
  }

  setSiteDisplayController(controller: BrowserSiteDisplayController): void {
    this.siteDisplayController = controller
  }

  /** Site zoom and color scheme for hosted pages, which have no renderer IPC of their own. */
  getSiteDisplayController(): BrowserSiteDisplayController | null {
    return this.siteDisplayController
  }

  setBrowserGuestStateChangedListener(listener: ((worktreeId: string) => void) | null): void {
    this.parts.notices.setListener(listener)
  }

  /** A window page's row fields changed: main-written rows take them. */
  setWindowPageRowChangedListener(listener: ((worktreeId: string) => void) | null): void {
    this.windowPageRows.setListener(listener)
  }

  setOffscreenTabOpener(...args: Parameters<Parts['linkTabs']['setOffscreenTabOpener']>): void {
    this.parts.linkTabs.setOffscreenTabOpener(...args)
  }

  setServerPagePopupPresenter(
    ...args: Parameters<Parts['popupWindows']['setServerPagePopupPresenter']>
  ): void {
    this.parts.popupWindows.setServerPagePopupPresenter(...args)
  }

  /** Tabs requested, popup outcomes and downloads attributed to the page, as they happen. */
  observePageEvents(...args: Parameters<Parts['pageEvents']['observe']>): () => void {
    return this.parts.pageEvents.observe(...args)
  }

  attachGuestPolicies(...args: Parameters<Parts['policies']['attachGuestPolicies']>): void {
    this.parts.policies.attachGuestPolicies(...args)
  }

  registerGuest(...args: Parameters<Parts['registration']['registerGuest']>): boolean {
    return this.parts.registration.registerGuest(...args)
  }

  // Headless serve uses offscreen contents without renderer webview bindings.
  registerOffscreenGuest(
    ...args: Parameters<Parts['registration']['registerOffscreenGuest']>
  ): boolean {
    return this.parts.registration.registerOffscreenGuest(...args)
  }

  unregisterGuest(...args: Parameters<Parts['teardown']['unregisterGuest']>): void {
    this.parts.teardown.unregisterGuest(...args)
  }

  /** Unregister only the browser guests hosted by one closing renderer window. */
  unregisterGuestsForRenderer(rendererWebContentsId: number): void {
    this.parts.teardown.unregisterGuestsForRenderer(rendererWebContentsId)
  }

  unregisterAll(): void {
    this.parts.teardown.unregisterAll()
  }

  /** Authorize tools for browsing and document guests; documents stay outside browsing maps. */
  getAuthorizedGuest(
    browserPageId: string,
    senderWebContentsId: number
  ): Electron.WebContents | null {
    return this.parts.getAuthorizedGuest(browserPageId, senderWebContentsId)
  }

  isGuestMemoryProtected(browserPageId: string): boolean {
    const { guests, listedPages } = this.parts
    const guestId = guests.guestIdByPageId.get(browserPageId)
    if (
      guestId === undefined ||
      this.grab.hasActiveGrabOp(browserPageId) ||
      this.control.isAgentUsingPage(browserPageId) ||
      this.downloads.unfinishedIds(browserPageId).length > 0 ||
      this.paintHolds.isPageHeld(browserPageId)
    ) {
      return true
    }
    return listedPages.getPopupPages().some((popup) => popup.openerBrowserPageId === browserPageId)
  }

  readGuestDiscardProtection(
    ...args: Parameters<Parts['memoryProtection']['readGuestDiscardProtection']>
  ): ReturnType<Parts['memoryProtection']['readGuestDiscardProtection']> {
    return this.parts.memoryProtection.readGuestDiscardProtection(...args)
  }

  invalidateGuestMemoryProtection(guest: Electron.WebContents): void {
    this.parts.memoryProtection.invalidate(guest)
  }

  getGuestWebContentsId(browserPageId: string): number | null {
    return this.parts.guests.guestIdByPageId.get(browserPageId) ?? null
  }

  getWebContentsIdByTabId(): ReadonlyMap<string, number> {
    return this.parts.guests.guestIdByPageId
  }

  getTabIdForWebContentsId(webContentsId: number): string | null {
    return this.parts.guests.pageIdByGuestId.get(webContentsId) ?? null
  }

  /** The browser workspace (outer tab) a registered page belongs to. */
  getWorkspaceIdForPage(browserPageId: string): string | null {
    return this.parts.guests.workspaceIdByPageId.get(browserPageId) ?? null
  }

  getPageIdsOfTab(browserTabId: string): string[] {
    return this.parts.guests.getPageIdsOfTab(browserTabId)
  }

  /** Includes popups owned by the page. */
  getOwningTabIdForGuestWebContentsId(guestWebContentsId: number): string | null {
    return this.parts.guests.owningPageId(guestWebContentsId)
  }

  getOwningTabIdForPage(browserPageId: string): string {
    return this.parts.listedPages.getOwningTabIdForPage(browserPageId)
  }

  getWorktreeIdForTab(browserPageId: string): string | undefined {
    return this.parts.listedPages.getWorktreeIdForTab(browserPageId)
  }

  getSessionProfileIdForTab(browserPageId: string): string | null {
    return this.parts.listedPages.getSessionProfileIdForTab(browserPageId)
  }

  getRendererContextForGuest(
    guestWebContentsId: number
  ): ReturnType<Parts['guests']['getRendererContextForGuest']> {
    return this.parts.guests.getRendererContextForGuest(guestWebContentsId)
  }

  resolvePagePromptTarget(guest: Electron.WebContents): BrowserPagePromptTarget | null {
    return this.parts.guests.resolvePagePromptTarget(guest)
  }

  getManagedBrowserGuestContext(webContentsId: number): ManagedBrowserGuestContext | null {
    return this.parts.guests.getManagedBrowserGuestContext(webContentsId)
  }

  isListedAsServerPage(guestWebContentsId: number): boolean {
    return this.parts.guests.isListedAsServerPage(guestWebContentsId)
  }

  isListedServerPopupPage(browserPageId: string): boolean {
    return this.parts.listedPages.isListedServerPopupPage(browserPageId)
  }

  hasListedServerPopupPages(worktreeId?: string): boolean {
    return this.parts.listedPages.hasListedServerPopupPages(worktreeId)
  }

  getPopupPages(): BrowserPopupPage[] {
    return this.parts.listedPages.getPopupPages()
  }

  presentPopupPage(browserPageId: string): void {
    this.parts.listedPages.presentPopupPage(browserPageId)
  }

  closePopupPage(browserPageId: string): Promise<boolean> {
    return this.parts.listedPages.closePopupPage(browserPageId)
  }

  openNewTabPopup(...args: Parameters<Parts['popups']['openNewTabPopup']>): boolean {
    return this.parts.popups.openNewTabPopup(...args)
  }

  requestExternalAppLaunch(
    ...args: Parameters<Parts['popups']['requestExternalAppLaunch']>
  ): boolean {
    return this.parts.popups.requestExternalAppLaunch(...args)
  }

  reportRouteGuestPopupBlocked(input: { openerWebContentsId: number; url: string }): void {
    this.parts.popups.reportRouteGuestPopupBlocked(input)
  }

  recordRouteGuestPopupOpened(input: { openerWebContentsId: number; url: string }): void {
    this.parts.popupWindows.recordOpenedPopup(input)
  }

  notifyPermissionDenied(args: {
    guestWebContentsId: number
    permission: string
    rawUrl: string
  }): void {
    this.parts.guestEvents.reportPermissionDenied(args.guestWebContentsId, {
      permission: args.permission,
      origin: safeOrigin(args.rawUrl)
    })
  }

  getBrowserPageLoadError(browserPageId: string): BrowserLoadError | null {
    const webContentsId = this.parts.listedPages.listedPageGuestId(browserPageId)
    return webContentsId === undefined ? null : (this.parts.loadErrors.get(webContentsId) ?? null)
  }

  isBrowserTabAudioMuted(browserTabId: string): boolean {
    return this.windowPageRows.isTabMuted(browserTabId)
  }

  setGuestAudioMuted(guest: Electron.WebContents, muted: boolean): void {
    this.parts.audio.setGuestAudioMuted(guest, muted)
  }

  getBrowserPageAudioRowFields(browserPageId: string): { audible?: true; audioMuted?: true } {
    return this.parts.audio.getBrowserPageAudioRowFields(browserPageId)
  }

  resolveBrowserGuestRequestUserAgent(
    ...args: Parameters<Parts['userAgents']['resolveBrowserGuestRequestUserAgent']>
  ): ReturnType<Parts['userAgents']['resolveBrowserGuestRequestUserAgent']> {
    return this.parts.userAgents.resolveBrowserGuestRequestUserAgent(...args)
  }

  isPopupInitialNavigationTo(guest: Electron.WebContents, url: string): boolean {
    return this.parts.navigations.isPopupInitialNavigationTo(guest, url)
  }

  getInFlightNavigationUrl(guest: Electron.WebContents): string | null {
    return this.parts.navigations.getInFlightNavigationUrl(guest)
  }

  noteCommandedNavigation(guest: Electron.WebContents, url: string): void {
    this.parts.navigations.noteCommanded(guest, url)
  }

  awaitedOrigin(guest: Electron.WebContents): string | null {
    return this.parts.navigations.awaitedOrigin(guest)
  }

  readGuestDestination(guest: Electron.WebContents): string | null {
    return this.parts.navigations.readGuestDestination(guest)
  }

  setViewportScrollState(
    ...args: Parameters<Parts['viewportScroll']['setViewportScrollState']>
  ): void {
    this.parts.viewportScroll.setViewportScrollState(...args)
  }

  setScreencastViewportInPane(
    ...args: Parameters<Parts['screencastViewport']['setScreencastViewportInPane']>
  ): Promise<boolean> {
    return this.parts.screencastViewport.setScreencastViewportInPane(...args)
  }

  setAnnotationViewportBridge(
    ...args: Parameters<Parts['annotationBridge']['setAnnotationViewportBridge']>
  ): Promise<boolean> {
    return this.parts.annotationBridge.setAnnotationViewportBridge(...args)
  }
}

export const browserManager = new BrowserManager()
setLoadedBrowserManager(browserManager)
export const browserCertificateTrustController = new BrowserCertificateTrustController({
  resolveManagedGuestContext: (webContentsId) =>
    browserManager.getManagedBrowserGuestContext(webContentsId),
  resolveWebContentsIdForPage: (browserPageId) =>
    browserManager.getGuestWebContentsId(browserPageId),
  resolveWebContents: (webContentsId) => webContents.fromId(webContentsId) ?? null,
  onFailureChanged: (webContentsId, failure, navigationUrl) =>
    browserManager.notifyCertificateFailureChanged(webContentsId, failure, navigationUrl)
})
browserManager.setCertificateTrustController(browserCertificateTrustController)
