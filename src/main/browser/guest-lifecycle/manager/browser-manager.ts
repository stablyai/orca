import { webContents } from 'electron'
import { BrowserCertificateTrustController } from '../../certificate-trust/browser-certificate-trust-controller'
import '../../../../shared/orca-profiles/constants'
import { ORCA_BROWSER_BLANK_URL } from '../../../../shared/browser/browser-blank-page'
import { normalizeBrowserNavigationUrl } from '../../../../shared/browser/navigation/browser-url'
import {
  expectBrowserPageDrive,
  resolveBrowserGuestDriveContentsWith,
  type BrowserGuestDrive
} from '../prompts/browser-external-app-guest-state'
// oxlint-disable-next-line import/no-cycle -- browser subsystem singleton hub (browserManager); breaking it needs DI and test-mock updates, left for a human
import { BrowserManagerEventForwarding } from './browser-manager-event-forwarding'

type OpenLinkInTab = (url: string, activate: boolean) => void

export class BrowserManager extends BrowserManagerEventForwarding {
  protected openLinkInOrcaTab(
    browserTabId: string,
    rawUrl: string,
    activate?: boolean,
    // Opened while an agent or raw CDP client drives the page, not by the desktop user's own click.
    drive: BrowserGuestDrive | null = null
  ): boolean {
    const agentOpened = drive?.agentOpened === true
    const renderer = this.resolveRendererForBrowserTab(browserTabId)
    const normalizedUrl = normalizeBrowserNavigationUrl(rawUrl)
    if (!normalizedUrl || normalizedUrl === ORCA_BROWSER_BLANK_URL) {
      return false
    }
    let open: OpenLinkInTab | null
    if (renderer) {
      // The new tab registers under this id, so its guest starts marked before it can ask.
      const newPageId = drive ? expectBrowserPageDrive(drive) : undefined
      if (newPageId === null) {
        return false
      }
      // The renderer owns Orca's tab model; forward the validated URL for materialization.
      open = (url, activateTab) =>
        renderer.send('browser:open-link-in-orca-tab', {
          browserPageId: browserTabId,
          ...(newPageId ? { newPageId } : {}),
          url,
          // An agent's link must not move the desktop user's view.
          ...(activateTab && !agentOpened ? {} : { activate: false })
        })
    } else {
      open = this.resolveOffscreenTabOpener(browserTabId)
    }
    if (!open) {
      return false
    }
    open(normalizedUrl, activate !== false)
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
// A route popup's mark lives on its opener, so the opener's destruction must be observable.
resolveBrowserGuestDriveContentsWith(
  (webContentsId) => webContents.fromId(webContentsId) ?? null,
  (webContentsId) => browserManager.getTabIdForWebContentsId(webContentsId)
)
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
