import { webContents } from 'electron'
import { BrowserCertificateTrustController } from '../../certificate-trust/browser-certificate-trust-controller'
import '../../../../shared/orca-profiles/constants'
import { ORCA_BROWSER_BLANK_URL } from '../../../../shared/browser/browser-blank-page'
import { normalizeBrowserNavigationUrl } from '../../../../shared/browser/navigation/browser-url'
// oxlint-disable-next-line import/no-cycle -- browser subsystem singleton hub (browserManager); breaking it needs DI and test-mock updates, left for a human
import { BrowserManagerEventForwarding } from './browser-manager-event-forwarding'
import { setLoadedBrowserManager } from '../../loaded-browser-singletons'

type OpenLinkInTab = (url: string, activate: boolean) => void

export class BrowserManager extends BrowserManagerEventForwarding {
  protected allowsNamedTabPopup(guestId: number, browserTabId: string): boolean {
    if (this.resolveRendererForBrowserTab(browserTabId)) {
      return !this.isListedAsServerPage(guestId) && !this.pageInputCredit.peekPopup(browserTabId)
    }
    return this.resolveOffscreenTabOpener(browserTabId) !== null
  }

  protected openLinkInOrcaTab(
    browserTabId: string,
    rawUrl: string,
    options?: { activate?: boolean; agentOpened?: boolean; usePopupCredit?: boolean }
  ): boolean {
    const activate = options?.activate
    // Opened while an agent drives the page, not by the desktop user's own click.
    const agentOpened = options?.agentOpened ?? false
    const usePopupCredit = options?.usePopupCredit ?? false
    const renderer = this.resolveRendererForBrowserTab(browserTabId)
    const open: OpenLinkInTab | null = renderer
      ? // The renderer owns Orca's tab model; forward the validated URL for materialization.
        (url, activateTab) => {
          this.pageInputCredit.consume(browserTabId)
          renderer.send('browser:open-link-in-orca-tab', {
            browserPageId: browserTabId,
            url,
            // An agent's link must not move the desktop user's view.
            ...(activateTab && !agentOpened ? {} : { activate: false })
          })
        }
      : this.resolveOffscreenTabOpener(browserTabId, usePopupCredit)
    if (!open) {
      return false
    }
    const normalizedUrl = normalizeBrowserNavigationUrl(rawUrl)
    if (!normalizedUrl || normalizedUrl === ORCA_BROWSER_BLANK_URL) {
      return false
    }
    open(normalizedUrl, activate !== false)
    this.pageEvents.emit(browserTabId, { kind: 'tab', url: normalizedUrl })
    return true
  }

  /** Headless serve pages have no renderer tab model; the runtime opens tabs in their workspace. A page with no workspace (orcad's Electron browser) has no tab list to open into. */
  private resolveOffscreenTabOpener(
    browserTabId: string,
    usePopupCredit = false
  ): OpenLinkInTab | null {
    const opener = this.offscreenTabOpener
    const webContentsId = this.webContentsIdByTabId.get(browserTabId)
    const guest =
      webContentsId === undefined ? null : this.getManagedBrowserGuestContext(webContentsId)
    const worktreeId = guest?.worktreeId
    if (!opener || guest?.owner !== 'offscreen' || !worktreeId) {
      return null
    }
    return (url, activate) =>
      opener({
        worktreeId,
        profileId: guest.sessionProfileId,
        url,
        activate,
        pairedDeviceId: usePopupCredit
          ? this.pageInputCredit.consumePopup(browserTabId)
          : this.pageInputCredit.consume(browserTabId)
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
