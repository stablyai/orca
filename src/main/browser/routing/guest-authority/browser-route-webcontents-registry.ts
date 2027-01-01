import type { WebContents } from 'electron'
import type { History } from '../../guest-lifecycle/browser-page-memory-state'
import {
  initializeClaimedBrowserRouteGuest,
  whenRouteGuestExtensionsReady
} from './browser-route-guest-initialization'
import type {
  BrowserRouteGuestLifecycleClaim,
  BrowserRoutePageAuthorityRetirement,
  BrowserRoutePageGuestIdentity as GuestIdentity
} from './browser-route-page-authority'
import {
  closeRouteGuest,
  browserRouteRegistrationMatchesGuest,
  isBlankRouteGuest,
  isRouteGuestDestroyed,
  isValidBlankRouteGuest
} from './browser-route-guest-guard'
import { claimRegisteredBrowserRouteGuestLifecycle } from './browser-route-guest-lifecycle-claim'
import {
  releaseBrowserRouteGuest,
  retireBrowserRoutePageAuthority,
  retireBrowserRouteRendererGuests,
  retireObservedBrowserRouteGuest,
  type DestroyedBrowserRouteGuest
} from './browser-route-guest-release'
import {
  grantBrowserRouteGuestNavigation,
  revokeBrowserRouteGuestNavigation
} from './browser-route-navigation-authority'
import {
  beginBrowserRouteGuestRetirement,
  retireBrowserRouteGuestPage,
  createBrowserRouteGuestState,
  installBrowserRouteGuestQuarantine,
  isBrowserRouteGuestNavigationAllowed,
  navigateBrowserRouteGuest
} from './browser-route-guest-lifecycle'
import type { BrowserRouteGuestState as GuestState } from './browser-route-webcontents-state'
import { enforceBrowserRouteWebRtcPolicy } from '../../network/egress/browser-route-webrtc-policy'
import {
  grantReconciledBrowserRouteGuestNavigation,
  rekeyBrowserRouteGuest,
  type BrowserRouteGuestLifecycleRekey
} from './browser-route-webcontents-rekey'
import { registerBrowserRouteGuest } from './browser-route-webcontents-registration'
import {
  BrowserRoutePageAvailability,
  reportBrowserRoutePageAvailabilityLoss
} from './browser-route-page-availability'
import type { BrowserRouteWebContentsRegistryDependencies } from './browser-route-webcontents-registry-dependencies'

export class BrowserRouteWebContentsRegistry {
  private readonly maxGuests: number
  private readonly guests = new Map<number, GuestState>()
  private readonly guestsByPage = new Map<string, GuestState>()
  private readonly destroyedGuests = new Map<number, DestroyedBrowserRouteGuest>()
  private readonly pageAvailability = new BrowserRoutePageAvailability()
  readonly watchPageAvailability = this.pageAvailability.watch

  constructor(private readonly dependencies: BrowserRouteWebContentsRegistryDependencies) {
    this.maxGuests = dependencies.maxGuests ?? 256
  }

  attachGuest(guest: WebContents): boolean {
    let partition: string | null
    try {
      partition = this.dependencies.getPartitionForSession(guest.session)
    } catch {
      closeRouteGuest(guest)
      return false
    }
    if (partition === null) {
      return false
    }
    const existing = this.guests.get(guest.id)
    if (existing?.guest === guest) {
      return true
    }
    const state = this.createGuestState(guest, partition)
    try {
      installBrowserRouteGuestQuarantine(state, this.dependencies, (url) =>
        this.navigationAllowed(state, url, false)
      )
    } catch {
      state.popups?.dispose()
      closeRouteGuest(guest)
      return false
    }
    if (!enforceBrowserRouteWebRtcPolicy(guest, () => this.releaseGuest(state))) {
      state.popups?.dispose()
      return false
    }
    let isValid = false
    try {
      isValid = isValidBlankRouteGuest(guest)
    } catch {}
    if (existing || this.guests.size >= this.maxGuests || !isValid) {
      state.popups?.dispose()
      closeRouteGuest(guest)
      if (isRouteGuestDestroyed(guest)) {
        this.releaseGuest(state)
      }
      return false
    }

    this.destroyedGuests.delete(guest.id)
    this.guests.set(guest.id, state)
    return true
  }

  registerGuest(registration: GuestIdentity): boolean {
    return registerBrowserRouteGuest({
      registration,
      state: this.guests.get(registration.webContentsId),
      guestsByPage: this.guestsByPage,
      getPreparedPageAuthority: (page) => this.dependencies.getPreparedPageAuthority(page),
      registrationMatchesGuest: (state, page) => this.registrationMatchesGuest(state, page),
      hasLivePageAuthority: (state) => this.hasLivePageAuthority(state)
    })
  }

  claimGuestLifecycle(registration: GuestIdentity): BrowserRouteGuestLifecycleClaim | null {
    return claimRegisteredBrowserRouteGuestLifecycle(
      registration,
      this.guests.get(registration.webContentsId),
      (state) => this.registrationMatchesGuest(state, registration),
      (state) => this.hasLivePageAuthority(state)
    )
  }

  rekeyGuestLifecycle(
    claim: BrowserRouteGuestLifecycleClaim,
    next: GuestIdentity
  ): BrowserRouteGuestLifecycleRekey | null {
    return rekeyBrowserRouteGuest({
      claim,
      next,
      state: this.guests.get(claim.registration.webContentsId),
      guestsByPage: this.guestsByPage,
      dependencies: this.dependencies,
      registrationMatchesGuest: (state, registration) =>
        this.registrationMatchesGuest(state, registration),
      claimGuestLifecycle: (registration) => this.claimGuestLifecycle(registration)
    })
  }

  grantNavigation(registration: GuestIdentity): boolean {
    const state = this.guests.get(registration.webContentsId)
    return grantBrowserRouteGuestNavigation({
      registration,
      state,
      registrationMatches: () =>
        Boolean(
          state &&
          isBlankRouteGuest(state.guest) &&
          this.registrationMatchesGuest(state, registration)
        ),
      hasLivePageAuthority: () => Boolean(state && this.hasLivePageAuthority(state))
    })
  }

  grantReconciledNavigation(claim: BrowserRouteGuestLifecycleClaim): boolean {
    return grantReconciledBrowserRouteGuestNavigation({
      claim,
      state: this.guests.get(claim.registration.webContentsId),
      registrationMatchesGuest: (state, registration) =>
        this.registrationMatchesGuest(state, registration),
      hasLivePageAuthority: (state) => this.hasLivePageAuthority(state)
    })
  }

  revokeNavigation(claim: BrowserRouteGuestLifecycleClaim): boolean {
    const registration = claim.registration
    const state = this.guests.get(registration.webContentsId)
    return revokeBrowserRouteGuestNavigation({
      claim,
      state,
      registrationMatches: () =>
        Boolean(state && this.registrationMatchesGuest(state, registration))
    })
  }

  /** `history` takes the place of loading `rawUrl` when the guest has not loaded anything yet. */
  async navigateGuest(
    claim: BrowserRouteGuestLifecycleClaim,
    rawUrl: string,
    history?: History,
    waitFor: 'start' | 'load' = 'load'
  ): Promise<boolean> {
    return navigateBrowserRouteGuest(
      claim.registration,
      rawUrl,
      this.currentGuestState(claim),
      history,
      waitFor
    )
  }

  whenGuestExtensionsReady(claim: BrowserRouteGuestLifecycleClaim): Promise<void> | null {
    return whenRouteGuestExtensionsReady(this.guests.get(claim.registration.webContentsId))
  }

  initializeGuest(
    claim: BrowserRouteGuestLifecycleClaim,
    url: string,
    signal: AbortSignal
  ): Promise<string> {
    return initializeClaimedBrowserRouteGuest(
      claim,
      url,
      signal,
      this.guests,
      (state) =>
        this.registrationMatchesGuest(state, claim.registration) && this.hasLivePageAuthority(state)
    )
  }

  beginGuestRetirement(claim: BrowserRouteGuestLifecycleClaim): Promise<void> | null {
    const registration = claim.registration
    const state = this.guests.get(registration.webContentsId)
    return beginBrowserRouteGuestRetirement({
      claim,
      state,
      registrationMatches: () =>
        Boolean(state && this.registrationMatchesGuest(state, registration)),
      ...this.retirementCallbacks(registration)
    })
  }

  retireObservedGuest(registration: GuestIdentity): Promise<void> | null {
    return retireObservedBrowserRouteGuest({
      registration,
      state: this.guests.get(registration.webContentsId),
      destroyedGuests: this.destroyedGuests,
      registrationMatches: (state) => this.registrationMatchesGuest(state, registration),
      ...this.retirementCallbacks(registration)
    })
  }

  retirePageAuthority(retirement: BrowserRoutePageAuthorityRetirement): boolean {
    return retireBrowserRoutePageAuthority(retirement, this.guestsByPage, (state) =>
      this.revokeGuest(state)
    )
  }

  retireRenderer(rendererWebContentsId: number): void {
    retireBrowserRouteRendererGuests({
      rendererWebContentsId,
      guests: this.guests.values(),
      retireGuest: (state) => {
        reportBrowserRoutePageAvailabilityLoss(state, this.pageAvailability)
        this.retireGuestPage(state)
      },
      retirePreparedPages: (id) => this.dependencies.retirePreparedPagesOwnedByRenderer(id)
    })
  }

  private currentGuestState(claim: BrowserRouteGuestLifecycleClaim): GuestState | undefined {
    const state = this.guests.get(claim.registration.webContentsId)
    return state?.guestAuthority === claim.guestAuthority &&
      this.registrationMatchesGuest(state, claim.registration) &&
      this.hasLivePageAuthority(state)
      ? state
      : undefined
  }

  private createGuestState(guest: WebContents, partition: string): GuestState {
    return createBrowserRouteGuestState(guest, partition, {
      navigationAllowed: (state, url) => this.navigationAllowed(state, url),
      retire: (state) => {
        reportBrowserRoutePageAvailabilityLoss(state, this.pageAvailability)
        this.retireGuestPage(state)
      },
      release: (state) => this.releaseGuest(state)
    })
  }

  private navigationAllowed(state: GuestState, url: string, allowBlank = true): boolean {
    const isCurrent = () =>
      state.registration !== null &&
      this.registrationMatchesGuest(state, state.registration) &&
      this.hasLivePageAuthority(state)
    return isBrowserRouteGuestNavigationAllowed(state, url, isCurrent, allowBlank)
  }

  private registrationMatchesGuest(state: GuestState, registration: GuestIdentity): boolean {
    return browserRouteRegistrationMatchesGuest(
      state,
      registration,
      this.dependencies.getPartitionForSession
    )
  }

  private hasLivePageAuthority(state: GuestState): boolean {
    return Boolean(
      !state.retirementRequested &&
      state.registration &&
      state.pageAuthority !== null &&
      this.dependencies.getPreparedPageAuthority(state.registration) === state.pageAuthority
    )
  }

  private revokeGuest(state: GuestState): void {
    state.navigationGranted = false
    state.popups?.closeAll()
    closeRouteGuest(state.guest)
    if (isRouteGuestDestroyed(state.guest)) {
      this.releaseGuest(state)
    }
  }

  private retireGuestPage(state: GuestState): void {
    retireBrowserRouteGuestPage(state, this.dependencies, () => this.revokeGuest(state))
  }

  private retirementCallbacks(registration: GuestIdentity) {
    return {
      hasPreparedAuthority: () => this.dependencies.getPreparedPageAuthority(registration) !== null,
      retireRegistered: (guestState: GuestState) => this.retireGuestPage(guestState),
      revokeUnregistered: (guestState: GuestState) => this.revokeGuest(guestState)
    }
  }

  private releaseGuest(state: GuestState): void {
    releaseBrowserRouteGuest(state, this.guests, this.guestsByPage, this.destroyedGuests)
  }
}
