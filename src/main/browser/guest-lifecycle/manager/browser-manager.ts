import { webContents } from 'electron'
import { BrowserCertificateTrustController } from '../../certificate-trust/browser-certificate-trust-controller'
import '../../../../shared/orca-profiles/constants'
import { ORCA_BROWSER_BLANK_URL } from '../../../../shared/browser/browser-blank-page'
import { normalizeBrowserNavigationUrl } from '../../../../shared/browser/navigation/browser-url'
import { setGuestFavicon } from './navigation/browser-guest-tab-favicon'
// oxlint-disable-next-line import/no-cycle -- browser subsystem singleton hub (browserManager); breaking it needs DI and test-mock updates, left for a human
import { BrowserPageInputListeners } from './browser-page-input-listeners'
import { BrowserManagerGrab } from './grab/browser-manager-grab'
import { setLoadedBrowserManager } from '../../loaded-browser-singletons'
import { mintBrowserPageInitialReferrer } from '../browser-page-initial-referrer'

type OpenLinkInTab = (url: string, activate: boolean, httpReferrer?: Electron.Referrer) => void

export class BrowserManager extends BrowserManagerGrab {
  protected readonly pageInputListeners = new BrowserPageInputListeners({
    rendererIdByPageId: this.rendererWebContentsIdByTabId,
    worktreeIdByPageId: this.worktreeIdByTabId,
    workspaceIdByPageId: this.workspaceIdByPageId,
    settings: () => this.settingsResolver?.(),
    floatingWorkspaceShortcutsActive: () => this.getFloatingWorkspaceShortcutsActive(),
    shouldForwardDictationShortcut: () => this.shouldForwardDictationShortcut?.() ?? false,
    rendererForPage: (browserPageId) => this.resolveRendererForBrowserTab(browserPageId),
    authorizedGuest: (browserPageId, rendererWebContentsId) =>
      this.getAuthorizedGuest(browserPageId, rendererWebContentsId),
    hasActiveGrabOp: (browserPageId) => this.hasActiveGrabOp(browserPageId),
    isViewportPresetActive: (browserPageId, guestWebContentsId) =>
      this.isViewportPresetActive(browserPageId, guestWebContentsId),
    canViewportScroll: (browserPageId, mouse) => this.canViewportScroll(browserPageId, mouse),
    recordViewportScrollDelta: (browserPageId, deltaX, deltaY) =>
      this.recordViewportScrollDelta(browserPageId, deltaX, deltaY)
  })

  /** Null for a guest that shows no icon, undefined for one that has not said yet. */
  readGuestTabFavicon(guestId: number): string | null | undefined {
    return this.remoteTabFaviconUrlByGuestId.get(guestId)
  }

  /** Where someone sent a guest that is still loading; null for a navigation the page chose. */
  readGuestDestination(guest: Electron.WebContents): string | null {
    const pending = guest.isLoadingMainFrame()
      ? this.pendingNavigationByGuestId.get(guest.id)
      : undefined
    return pending && !pending.startedByOwnPage ? pending.currentUrl : null
  }

  /** An icon on the page's own loopback, which only its guest could load for this desktop. */
  setHostedPageReadFavicon(browserPageId: string, guestId: number, icon: string | null): void {
    setGuestFavicon(this.remoteTabFaviconUrlByGuestId, guestId, browserPageId, icon)
  }

  /** A server page's popup, or one a paired viewer's click opened, streams to viewers and stays hidden here. */
  protected isPopupShownToViewers(guestId: number, browserTabId: string | null): boolean {
    return (
      this.isListedAsServerPage(guestId) ||
      Boolean(browserTabId && this.pageInputCredit.peekPopup(browserTabId))
    )
  }

  protected allowsNamedTabPopup(guestId: number, browserTabId: string): boolean {
    if (this.resolveRendererForBrowserTab(browserTabId)) {
      return !this.isPopupShownToViewers(guestId, browserTabId)
    }
    return this.resolveOffscreenTabOpener(browserTabId) !== null
  }

  protected openLinkInOrcaTab(
    browserTabId: string,
    rawUrl: string,
    activate?: boolean,
    // Opened while an agent drives the page, not by the desktop user's own click.
    agentOpened = false,
    httpReferrer?: Electron.Referrer
  ): boolean {
    const renderer = this.resolveRendererForBrowserTab(browserTabId)
    const open: OpenLinkInTab | null = renderer
      ? // The renderer owns Orca's tab model; forward the validated URL for materialization.
        (url, activateTab, referrer) => {
          this.pageInputCredit.consume(browserTabId)
          const referrerToken = referrer
            ? mintBrowserPageInitialReferrer(renderer.id, url, referrer)
            : undefined
          renderer.send('browser:open-link-in-orca-tab', {
            browserPageId: browserTabId,
            url,
            // An agent's link must not move the desktop user's view.
            ...(activateTab && !agentOpened ? {} : { activate: false }),
            ...(referrerToken ? { referrerToken } : {})
          })
        }
      : this.resolveOffscreenTabOpener(browserTabId)
    if (!open) {
      return false
    }
    const normalizedUrl = normalizeBrowserNavigationUrl(rawUrl)
    if (!normalizedUrl || normalizedUrl === ORCA_BROWSER_BLANK_URL) {
      return false
    }
    const effectiveReferrer =
      httpReferrer && /^https?:/i.test(normalizedUrl) ? httpReferrer : undefined
    open(normalizedUrl, activate !== false, effectiveReferrer)
    this.pageEvents.emit(browserTabId, { kind: 'tab', url: normalizedUrl })
    return true
  }

  /** Headless serve pages have no renderer tab model; the runtime opens tabs in their workspace. A page with no workspace (orcad's Electron browser) has no tab list to open into. */
  private resolveOffscreenTabOpener(browserTabId: string): OpenLinkInTab | null {
    const opener = this.offscreenTabOpener
    const webContentsId = this.webContentsIdByTabId.get(browserTabId)
    const guest =
      webContentsId === undefined ? null : this.getManagedBrowserGuestContext(webContentsId)
    const worktreeId = guest?.worktreeId
    if (!opener || guest?.owner !== 'offscreen' || !worktreeId) {
      return null
    }
    return (url, activate, httpReferrer) =>
      opener({
        worktreeId,
        profileId: guest.sessionProfileId,
        url,
        activate,
        pairedDeviceId: this.pageInputCredit.consume(browserTabId),
        ...(httpReferrer ? { httpReferrer } : {})
      })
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
