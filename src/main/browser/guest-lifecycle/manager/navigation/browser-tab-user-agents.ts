import { webContents } from 'electron'
import {
  getBrowserProcessUserAgentIdentity,
  isBrowserProcessUserAgentInitialized
} from '../../../identity/browser-process-user-agent'
import type { BrowserSessionRequestUserAgentResolver } from '../../../identity/requests/browser-session-ua'
import {
  desktopUserAgentMetadata,
  distinctSiteTabIdentities,
  resolveBrowserTabIdentity
} from '../../../identity/browser-tab-identity'
import type { BrowserTabIdentity } from '../../../identity/browser-tab-identity'
import type {
  CdpUserAgentOverride,
  CdpUserAgentOverrideOperation,
  CdpUserAgentOverrideState
} from './browser-user-agent-override-state'
import type { BrowserGuestLookup } from '../registration/browser-guest-directory'
import type { BrowserViewportRecords } from '../viewport/browser-viewport-records'
import type { BrowserPendingNavigations } from './browser-pending-navigations'
import { setBrowserGuestPageUserAgentDemand } from '../../../identity/requests/browser-session-ua-demand'
import { teamsRequestUserAgent } from '../../../identity/browser-site-user-agent'
import { errorMessage } from '../../../../../shared/errors/error-message'

/** The user agent each tab presents: a site's pinned one, a mobile preset's, or Orca's own. */
export class BrowserTabUserAgents {
  // Track pending and confirmed CDP identities without treating failed writes as installed.
  private readonly overrideStateByGuestId = new Map<number, CdpUserAgentOverrideState>()

  constructor(
    private readonly guests: Pick<BrowserGuestLookup, 'pageIdByGuestId'>,
    private readonly navigations: Pick<
      BrowserPendingNavigations,
      'getInFlightNavigationUrl' | 'targetUrl'
    >,
    private readonly viewports: Pick<BrowserViewportRecords, 'preset'>
  ) {}

  /** The guest's CDP session, and the override it held, is gone or another client's now. */
  forgetOverride(guestId: number): void {
    this.overrideStateByGuestId.delete(guestId)
  }

  clear(): void {
    this.overrideStateByGuestId.clear()
  }

  resolveBrowserGuestRequestUserAgent(
    request: Parameters<BrowserSessionRequestUserAgentResolver>[0]
  ): BrowserTabIdentity {
    const processIdentity = getBrowserProcessUserAgentIdentity()
    const pendingUrl =
      request.webContentsId === undefined
        ? undefined
        : this.navigations.targetUrl(request.webContentsId)
    const standingOverride =
      request.webContentsId === undefined ? undefined : this.standingOverride(request.webContentsId)
    // A request carrying a site's pinned UA comes from that site's tab, e.g. a sign-in subresource.
    for (const site of distinctSiteTabIdentities(processIdentity.userAgent)) {
      const siteUserAgent = site.identity.userAgent
      const navigationStaysOnSite = pendingUrl === undefined || site.matchesUrl(pendingUrl)
      if (request.currentUserAgent === siteUserAgent && navigationStaysOnSite) {
        return site.identity
      }
      if (
        !standingOverride &&
        request.effectiveUserAgent === siteUserAgent &&
        navigationStaysOnSite
      ) {
        return site.identity
      }
      if (standingOverride?.userAgent === siteUserAgent) {
        return site.identity
      }
    }
    // Shared/service workers lack a guest ID and retain the process identity.
    // Derive mobile identity from the standing override, never an unapplied preset.
    return resolveBrowserTabIdentity({
      url: request.url,
      mobile: standingOverride?.userAgentMetadata?.mobile === true,
      processIdentity
    })
  }

  // Popups have no device-metrics override; never inherit the opener tab's mobile identity.
  private hasMobileViewportApplied(guestWebContentsId: number): boolean {
    const browserPageId = this.guests.pageIdByGuestId.get(guestWebContentsId)
    const preset = browserPageId ? this.viewports.preset(browserPageId) : undefined
    return preset?.guestWebContentsId === guestWebContentsId && preset.applied?.mobile === true
  }

  /** Write synchronously at cross-document navigation start; later UA writes can abort or reload. */
  presentAtNavigationStart(
    guest: Electron.WebContents,
    url: string,
    sameDocument: boolean
  ): Promise<boolean> {
    const identity = this.identityFor(guest, url)
    this.noteDemand(guest, url, identity)
    // Mobile identity needs CDP metadata that setUserAgent cannot supply.
    const webContentsUserAgent =
      identity.kind === 'site' ? identity.userAgent : getBrowserProcessUserAgentIdentity().userAgent
    let presentedByWebContents = guest.getUserAgent()
    if (!sameDocument && presentedByWebContents !== webContentsUserAgent) {
      guest.setUserAgent(webContentsUserAgent)
      presentedByWebContents = webContentsUserAgent
    }
    return this.writeIdentity(guest, identity, presentedByWebContents)
  }

  retarget(guest: Electron.WebContents, url: string): Promise<boolean> {
    const identity = this.identityFor(guest, url)
    this.noteDemand(guest, url, identity)
    return this.writeIdentity(guest, identity, guest.getUserAgent())
  }

  /**
   * Synchronous so the session's header policy listens before this navigation's request. Until
   * the target commits, the current page (or a navigation that turns into a download) still needs
   * its own rewrites.
   */
  private noteDemand(guest: Electron.WebContents, url: string, identity: BrowserTabIdentity): void {
    const committed = guest.getURL()
    setBrowserGuestPageUserAgentDemand(
      guest.session,
      guest.id,
      rewritesRequestHeaders(url, identity) ||
        rewritesRequestHeaders(committed, this.identityFor(guest, committed))
    )
  }

  // Applying or clearing a mobile preset (CDP detach clears it) changes the page's header demand.
  noteViewportApplied(guestWebContentsId: number): void {
    const guest = webContents.fromId(guestWebContentsId)
    if (guest && !guest.isDestroyed() && isBrowserProcessUserAgentInitialized()) {
      // A navigation still in flight keeps its destination's demand alongside the committed page's.
      const url = this.navigations.getInFlightNavigationUrl(guest) ?? guest.getURL()
      this.noteDemand(guest, url, this.identityFor(guest, url))
    }
  }

  /** At commit: the new page's own demand; the old document's iframes are gone. */
  settleDemand(guest: Electron.WebContents): void {
    // A commit can fire before startup sets the identity; nothing rewrites yet.
    if (!isBrowserProcessUserAgentInitialized()) {
      return
    }
    const url = guest.getURL()
    setBrowserGuestPageUserAgentDemand(
      guest.session,
      guest.id,
      rewritesRequestHeaders(url, this.identityFor(guest, url)),
      'clear'
    )
  }

  hasOverrideWork(guest: Electron.WebContents, url: string): boolean {
    return this.overrideFor(guest, this.identityFor(guest, url), guest.getUserAgent()) !== null
  }

  private identityFor(guest: Electron.WebContents, url: string): BrowserTabIdentity {
    return resolveBrowserTabIdentity({
      url,
      mobile: this.hasMobileViewportApplied(guest.id),
      processIdentity: getBrowserProcessUserAgentIdentity()
    })
  }

  // Clear redundant overrides to preserve client hints; UA-only CDP overrides suppress them.
  private writeIdentity(
    guest: Electron.WebContents,
    identity: BrowserTabIdentity,
    presentedByWebContents: string
  ): Promise<boolean> {
    const override = this.overrideFor(guest, identity, presentedByWebContents)
    // Without CDP, leave navigation intact; session hooks still rewrite the request UA.
    return override ? this.write(guest, override) : Promise.resolve(true)
  }

  private overrideFor(
    guest: Electron.WebContents,
    identity: BrowserTabIdentity,
    presentedByWebContents: string
  ): CdpUserAgentOverride | null {
    const override: CdpUserAgentOverride =
      identity.kind === 'mobile'
        ? { userAgent: identity.userAgent, userAgentMetadata: identity.userAgentMetadata }
        : presentedByWebContents === identity.userAgent
          ? { userAgent: '' }
          : // Temporary override until cross-document navigation can update the WebContents UA.
            { userAgent: identity.userAgent, userAgentMetadata: desktopUserAgentMetadata() }
    const alreadyClear = override.userAgent === '' && !this.standingOverride(guest.id)
    return alreadyClear ? null : override
  }

  /** Includes pending writes; undefined when no nonempty override stands. */
  private standingOverride(guestId: number): CdpUserAgentOverride | undefined {
    const state = this.overrideStateByGuestId.get(guestId)
    const latestPending = state?.pending.at(-1)
    const current =
      latestPending && latestPending.sequence > (state?.confirmed?.sequence ?? -1)
        ? latestPending
        : state?.confirmed
    return current && current.override.userAgent !== '' ? current.override : undefined
  }

  canWrite(guest: Electron.WebContents): boolean {
    try {
      return !guest.isDestroyed() && guest.debugger.isAttached()
    } catch {
      return false
    }
  }

  // CDP dispatches writes in order; sequence tracking keeps stale completions from replacing newer state.
  write(guest: Electron.WebContents, override: CdpUserAgentOverride): Promise<boolean> {
    if (!this.canWrite(guest)) {
      return Promise.resolve(false)
    }
    const state = this.overrideStateByGuestId.get(guest.id) ?? {
      confirmed: null,
      nextSequence: 0,
      pending: []
    }
    const operation = { sequence: ++state.nextSequence, override }
    state.pending.push(operation)
    this.overrideStateByGuestId.set(guest.id, state)
    return guest.debugger.sendCommand('Emulation.setUserAgentOverride', override).then(
      () => this.settleWrite(guest.id, state, operation, true),
      (error: unknown) => {
        this.settleWrite(guest.id, state, operation, false)
        console.warn('[browser-manager] failed to write the tab user agent override', {
          guestWebContentsId: guest.id,
          error: errorMessage(error)
        })
        return false
      }
    )
  }

  private settleWrite(
    guestId: number,
    state: CdpUserAgentOverrideState,
    operation: CdpUserAgentOverrideOperation,
    succeeded: boolean
  ): boolean {
    if (this.overrideStateByGuestId.get(guestId) !== state) {
      return false
    }
    if (succeeded && (state.confirmed?.sequence ?? -1) < operation.sequence) {
      state.confirmed = operation
    }
    const pendingIndex = state.pending.indexOf(operation)
    if (pendingIndex !== -1) {
      state.pending.splice(pendingIndex, 1)
    }
    if (
      (state.confirmed === null || state.confirmed.override.userAgent === '') &&
      state.pending.length === 0
    ) {
      this.overrideStateByGuestId.delete(guestId)
    }
    return succeeded
  }
}

export function rewritesRequestHeaders(url: string, identity: BrowserTabIdentity): boolean {
  const processUserAgent = getBrowserProcessUserAgentIdentity().userAgent
  return (
    identity.kind === 'mobile' ||
    identity.userAgent !== processUserAgent ||
    teamsRequestUserAgent(url, processUserAgent) !== processUserAgent
  )
}
