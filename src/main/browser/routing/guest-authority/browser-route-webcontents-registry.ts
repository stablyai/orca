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
  isRouteGuestDestroyed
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
  admitAttachedBrowserRouteGuest,
  beginBrowserRouteGuestRetirement,
  retireBrowserRouteGuestPage,
  createBrowserRouteGuestState,
  isBrowserRouteGuestNavigationAllowed,
  navigateBrowserRouteGuest
} from './browser-route-guest-lifecycle'
import type { BrowserRouteGuestState as GuestState } from './browser-route-webcontents-state'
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
import {
  BrowserRoutePopupStateNotifier,
  createBrowserRoutePopupRegistryAccess,
  type BrowserRoutePagePopupStateEvent
} from './browser-route-guest-popup-tracker'
import type { BrowserRouteWebContentsRegistryDependencies } from './browser-route-webcontents-registry-dependencies'

export type { BrowserRoutePagePopupStateEvent }

export class BrowserRouteWebContentsRegistry {
  private readonly maxGuests: number
  private readonly guests = new Map<number, GuestState>()
  private readonly guestsByPage = new Map<string, GuestState>()
  private readonly destroyedGuests = new Map<number, DestroyedBrowserRouteGuest>()
  private readonly pageAvailability = new BrowserRoutePageAvailability()
  private readonly popupStates = new BrowserRoutePopupStateNotifier()
  private readonly popupAccess = createBrowserRoutePopupRegistryAccess(this.guests, (state, reg) =>
    this.isCurrentGuest(state, reg)
  )
  readonly watchPageAvailability = this.pageAvailability.watch
  readonly watchPopupState = this.popupStates.watch.bind(this.popupStates)
  readonly listPopups = this.popupAccess.listPopups
  readonly hasPopup = this.popupAccess.hasPopup
  readonly closePopup = this.popupAccess.closePopup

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
    const admitted = admitAttachedBrowserRouteGuest({
      state,
      existing,
      guestCount: this.guests.size,
      maxGuests: this.maxGuests,
      dependencies: this.dependencies,
      isPopupNavigationAllowed: (url) => this.navigationAllowed(state, url, false),
      onPopupState: (event) => this.popupStates.emit(state.registration, event),
      release: (guestState) => this.releaseGuest(guestState)
    })
    if (!admitted) {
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
    history?: History
  ): Promise<boolean> {
    return navigateBrowserRouteGuest(
      claim.registration,
      rawUrl,
      this.currentGuestState(claim),
      history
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
    return initializeClaimedBrowserRouteGuest(claim, url, signal, this.guests, (state) =>
      this.isCurrentGuest(state, claim.registration)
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
      this.isCurrentGuest(state, claim.registration)
      ? state
      : undefined
  }

  private isCurrentGuest(state: GuestState, registration: GuestIdentity): boolean {
    return this.registrationMatchesGuest(state, registration) && this.hasLivePageAuthority(state)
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
      state.registration !== null && this.isCurrentGuest(state, state.registration)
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
