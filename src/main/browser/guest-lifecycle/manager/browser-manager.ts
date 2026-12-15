import { webContents } from 'electron'
import { BrowserCertificateTrustController } from '../../certificate-trust/browser-certificate-trust-controller'
import '../../../../shared/topo-profiles/constants'
import { TOPO_BROWSER_BLANK_URL } from '../../../../shared/browser/browser-blank-page'
import { normalizeBrowserNavigationUrl } from '../../../../shared/browser/navigation/browser-url'
// oxlint-disable-next-line import/no-cycle -- browser subsystem singleton hub (browserManager); breaking it needs DI and test-mock updates, left for a human
import { BrowserManagerEventForwarding } from './browser-manager-event-forwarding'

type OpenLinkInTab = (url: string, activate: boolean) => void

export class BrowserManager extends BrowserManagerEventForwarding {
  protected openLinkInTopoTab(
    browserTabId: string,
    rawUrl: string,
    activate?: boolean,
    // Opened while an agent drives the page, not by the desktop user's own click.
    agentOpened = false
  ): boolean {
    const renderer = this.resolveRendererForBrowserTab(browserTabId)
    const open: OpenLinkInTab | null = renderer
<<<<<<< HEAD
      ? // The renderer owns Topo's tab model; forward the validated URL for materialization.
        (url, activateTab) =>
          renderer.send('browser:open-link-in-topo-tab', {
=======
      ? // The renderer owns Orca's tab model; forward the validated URL for materialization.
        (url, activateTab) => {
          this.pageInputCredit.consume(browserTabId)
          renderer.send('browser:open-link-in-orca-tab', {
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
            browserPageId: browserTabId,
            url,
            // An agent's link must not move the desktop user's view.
            ...(activateTab && !agentOpened ? {} : { activate: false })
          })
        }
      : this.resolveOffscreenTabOpener(browserTabId)
    if (!open) {
      return false
    }
    const normalizedUrl = normalizeBrowserNavigationUrl(rawUrl)
    if (!normalizedUrl || normalizedUrl === TOPO_BROWSER_BLANK_URL) {
      return false
    }
    open(normalizedUrl, activate !== false)
    this.pageEvents.emit(browserTabId, { kind: 'tab', url: normalizedUrl })
    return true
  }

  /** Headless serve pages have no renderer tab model; the runtime opens tabs in their workspace. A page with no workspace (topod's Electron browser) has no tab list to open into. */
  private resolveOffscreenTabOpener(browserTabId: string): OpenLinkInTab | null {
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
        pairedDeviceId: this.pageInputCredit.consume(browserTabId)
      })
  }
}

export const browserManager = new BrowserManager()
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
