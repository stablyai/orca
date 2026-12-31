import { randomUUID } from 'node:crypto'
import { ORCA_BROWSER_BLANK_URL } from '#shared/browser/browser-blank-page'
import { normalizeBrowserNavigationUrl } from '#shared/browser/navigation/browser-url'
import type { BrowserPageInputCredit } from '../../../routing/input-ownership/browser-page-input-credit'
import { mintBrowserPageInitialReferrer } from '../../browser-page-initial-referrer'
import type { BrowserPageEvents } from '../../page-activity/browser-page-events'
import type { BrowserGuestLookup } from '../registration/browser-guest-directory'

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

const MAX_REMEMBERED_OPENERS = 128

type OpenLinkInTab = (url: string, activate: boolean, httpReferrer?: Electron.Referrer) => void

/** Opens a page's link as an Orca tab, in the window showing the page or beside a headless one. */
export class BrowserLinkTabs {
  private offscreenTabOpener: ((request: OffscreenBrowserTabOpenRequest) => void) | null = null
  private readonly openerByPageId = new Map<string, string>()

  constructor(
    private readonly guests: Pick<
      BrowserGuestLookup,
      | 'guestIdByPageId'
      | 'rendererForPage'
      | 'isListedAsServerPage'
      | 'getManagedBrowserGuestContext'
    >,
    private readonly inputCredit: Pick<BrowserPageInputCredit, 'consume' | 'peekPopup'>,
    private readonly pageEvents: Pick<BrowserPageEvents, 'emit'>
  ) {}

  setOffscreenTabOpener(opener: ((request: OffscreenBrowserTabOpenRequest) => void) | null): void {
    this.offscreenTabOpener = opener
  }

  openerOf(browserPageId: string): string | undefined {
    return this.openerByPageId.get(browserPageId)
  }

  private mintOpenedPageId(openerPageId: string): string {
    const [oldest] = this.openerByPageId.keys()
    if (oldest !== undefined && this.openerByPageId.size >= MAX_REMEMBERED_OPENERS) {
      this.openerByPageId.delete(oldest)
    }
    const openedPageId = randomUUID()
    this.openerByPageId.set(openedPageId, openerPageId)
    return openedPageId
  }

  /** A server page's popup, or one a paired viewer's click opened, streams to viewers and stays hidden here. */
  isPopupShownToViewers(guestId: number, browserTabId: string | null): boolean {
    return (
      this.guests.isListedAsServerPage(guestId) ||
      Boolean(browserTabId && this.inputCredit.peekPopup(browserTabId))
    )
  }

  allowsNamedTabPopup(guestId: number, browserTabId: string): boolean {
    if (this.guests.rendererForPage(browserTabId)) {
      return !this.isPopupShownToViewers(guestId, browserTabId)
    }
    return this.resolveOffscreenTabOpener(browserTabId) !== null
  }

  openLinkInOrcaTab(
    browserTabId: string,
    rawUrl: string,
    activate?: boolean,
    // Opened while an agent drives the page, not by the desktop user's own click.
    agentOpened = false,
    httpReferrer?: Electron.Referrer
  ): boolean {
    const renderer = this.guests.rendererForPage(browserTabId)
    const open: OpenLinkInTab | null = renderer
      ? // The renderer owns Orca's tab model; forward the validated URL for materialization.
        (url, activateTab, referrer) => {
          this.inputCredit.consume(browserTabId)
          const referrerToken = referrer
            ? mintBrowserPageInitialReferrer(renderer.id, url, referrer)
            : undefined
          renderer.send('browser:open-link-in-orca-tab', {
            browserPageId: browserTabId,
            openedPageId: this.mintOpenedPageId(browserTabId),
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
    const webContentsId = this.guests.guestIdByPageId.get(browserTabId)
    const guest =
      webContentsId === undefined ? null : this.guests.getManagedBrowserGuestContext(webContentsId)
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
        pairedDeviceId: this.inputCredit.consume(browserTabId),
        ...(httpReferrer ? { httpReferrer } : {})
      })
  }
}
