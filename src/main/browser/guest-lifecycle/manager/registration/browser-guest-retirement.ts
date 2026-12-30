import { webContents } from 'electron'
import { browserPageEmulation } from '../../../cdp/commands/browser-page-emulation'
import type { BrowserCertificateTrustController } from '../../../certificate-trust/browser-certificate-trust-controller'
import { clearBrowserGuestUserAgentDemand } from '../../../identity/requests/browser-session-ua-demand'
import type { BrowserSiteDisplayController } from '../../../site-settings/display/browser-site-display-controller'
import { clearBrowserPageMemoryInvalidation } from '../../browser-page-memory'
import { clearBrowserGuestHttpAuthCredentials } from '../../prompts/browser-http-auth-credentials'
import type { BrowserGuestEventForwarder } from '../browser-guest-event-forwarder'
import type { BrowserPageControl } from '../control/browser-page-control'
import type { BrowserPageDownloads } from '../downloads/browser-page-downloads'
import type { BrowserGuestLoadErrors } from '../navigation/browser-guest-load-errors'
import type { BrowserPendingNavigations } from '../navigation/browser-pending-navigations'
import type { BrowserTabUserAgents } from '../navigation/browser-tab-user-agents'
import type { BrowserGuestPopups } from '../popups/browser-guest-popups'
import type { BrowserPageRowState } from '../rows/browser-page-row-state'
import { runBrowserGuestCleanupStep } from './browser-guest-cleanup-step'
import type { BrowserGuestDirectory, BrowserGuestLookup } from './browser-guest-directory'
import type { BrowserGuestMemoryProtection } from './browser-guest-memory-protection'
import type { BrowserGuestPolicies } from './browser-guest-policies'

type BrowserGuestRetirementDeps = {
  guests: Pick<BrowserGuestLookup, 'pageIdByGuestId' | 'popupOwnerByGuestId'> &
    Pick<BrowserGuestDirectory, 'revokeGuest' | 'forgetGuest'>
  policies: Pick<BrowserGuestPolicies, 'takeCleanup'>
  control: Pick<BrowserPageControl, 'releaseAgentLead'>
  popups: Pick<BrowserGuestPopups, 'forgetGuest'>
  userAgents: Pick<BrowserTabUserAgents, 'forgetOverride'>
  navigations: Pick<BrowserPendingNavigations, 'forget'>
  loadErrors: Pick<BrowserGuestLoadErrors, 'forgetGuest'>
  rowState: Pick<BrowserPageRowState, 'forgetGuest'>
  guestEvents: Pick<BrowserGuestEventForwarder, 'dropPending'>
  memory: Pick<BrowserGuestMemoryProtection, 'invalidate'>
  downloads: Pick<BrowserPageDownloads, 'cancelQueued'>
  certificateTrust: () => Pick<BrowserCertificateTrustController, 'onGuestRetired'> | null
  siteDisplay: () => Pick<BrowserSiteDisplayController, 'onGuestRetired'> | null
}

/** Takes one guest out of service: its admission first, then what each part keeps for it. */
export class BrowserGuestRetirement {
  constructor(private readonly deps: BrowserGuestRetirementDeps) {}

  retire(guestWebContentsId: number): void {
    const { guests } = this.deps
    const browserTabId = guests.pageIdByGuestId.get(guestWebContentsId)
    const openerId = guests.popupOwnerByGuestId.get(guestWebContentsId)?.rootGuestWebContentsId
    if (browserTabId) {
      clearBrowserPageMemoryInvalidation(browserTabId, guestWebContentsId)
    }
    guests.revokeGuest(guestWebContentsId)
    const policyCleanup = this.deps.policies.takeCleanup(guestWebContentsId)
    this.deps.control.releaseAgentLead(guestWebContentsId)
    guests.forgetGuest(guestWebContentsId, browserTabId !== undefined)
    this.deps.popups.forgetGuest(guestWebContentsId)
    this.deps.userAgents.forgetOverride(guestWebContentsId)
    clearBrowserGuestUserAgentDemand(guestWebContentsId)
    clearBrowserGuestHttpAuthCredentials(guestWebContentsId)
    this.deps.navigations.forget(guestWebContentsId)
    this.deps.guestEvents.dropPending(guestWebContentsId)
    this.deps.loadErrors.forgetGuest(guestWebContentsId)
    this.deps.rowState.forgetGuest(guestWebContentsId)
    runBrowserGuestCleanupStep('certificate trust', () =>
      this.deps.certificateTrust()?.onGuestRetired(guestWebContentsId)
    )
    runBrowserGuestCleanupStep('site display', () =>
      this.deps.siteDisplay()?.onGuestRetired(guestWebContentsId)
    )
    runBrowserGuestCleanupStep('page emulation', () =>
      browserPageEmulation.onGuestRetired(guestWebContentsId)
    )
    runBrowserGuestCleanupStep('policies', () => policyCleanup?.())
    runBrowserGuestCleanupStep('popup opener', () => {
      const opener = openerId === undefined ? null : webContents.fromId(openerId)
      if (opener) {
        this.deps.memory.invalidate(opener)
      }
    })
    runBrowserGuestCleanupStep('pending downloads', () =>
      this.deps.downloads.cancelQueued(guestWebContentsId)
    )
  }
}
