import {
  startBrowserPageAttach,
  waitForBrowserPageReady
} from '../../guest-lifecycle/browser-page-memory'
import { startBrowserGuestHistoryRestore } from '../../guest-lifecycle/browser-guest-history-snapshot'
import type { History } from '../../guest-lifecycle/browser-page-memory-state'
import type { BrowserRouteWebContentsRegistryDependencies } from './browser-route-webcontents-registry-dependencies'
import { normalizeBrowserNavigationUrl } from '../../../../shared/browser/navigation/browser-url'
import {
  isSameExtensionNavigation,
  parseChromeExtensionUrl
} from '../../../../shared/browser/extensions/browser-extension-url'
import '../../../../shared/orca-profiles/constants'
import { ORCA_BROWSER_BLANK_URL } from '../../../../shared/browser/browser-blank-page'
import type { WebContents } from 'electron'
import {
  browserRoutePageKey,
  type BrowserRouteGuestLifecycleClaim,
  type BrowserRoutePageGuestIdentity
} from './browser-route-page-authority'
import {
  closeRouteGuest,
  isRouteGuestDestroyed,
  isValidBlankRouteGuest,
  isValidRoutePageRegistration
} from './browser-route-guest-guard'
import { enforceBrowserRouteWebRtcPolicy } from '../../network/egress/browser-route-webrtc-policy'
import {
  createBrowserRouteGuestPopupController,
  type BrowserRouteGuestPopupDependencies
} from './browser-route-guest-popups'
import type { BrowserRouteGuestState } from './browser-route-webcontents-state'

export function admitAttachedBrowserRouteGuest(input: {
  state: BrowserRouteGuestState
  existing: BrowserRouteGuestState | undefined
  guestCount: number
  maxGuests: number
  dependencies: BrowserRouteWebContentsRegistryDependencies
  isPopupNavigationAllowed: (url: string) => boolean
  onPopupState?: BrowserRouteGuestPopupDependencies['onPopupState']
  release: (state: BrowserRouteGuestState) => void
}): boolean {
  const { state } = input
  try {
    installBrowserRouteGuestQuarantine(
      state,
      input.dependencies,
      input.isPopupNavigationAllowed,
      input.onPopupState
    )
  } catch {
    state.popups?.dispose()
    closeRouteGuest(state.guest)
    return false
  }
  if (!enforceBrowserRouteWebRtcPolicy(state.guest, () => input.release(state))) {
    state.popups?.dispose()
    return false
  }
  let isValid = false
  try {
    isValid = isValidBlankRouteGuest(state.guest)
  } catch {}
  if (input.existing || input.guestCount >= input.maxGuests || !isValid) {
    state.popups?.dispose()
    closeRouteGuest(state.guest)
    if (isRouteGuestDestroyed(state.guest)) {
      input.release(state)
    }
    return false
  }
  return true
}

export function createBrowserRouteGuestState(
  guest: WebContents,
  partition: string,
  callbacks: {
    navigationAllowed: (state: BrowserRouteGuestState, url: string) => boolean
    retire: (state: BrowserRouteGuestState) => void
    release: (state: BrowserRouteGuestState) => void
  }
): BrowserRouteGuestState {
  let resolveDestroyed = (): void => {}
  const whenDestroyed = new Promise<void>((resolve) => {
    resolveDestroyed = resolve
  })
  let rendererWebContentsId: number | null = null
  try {
    const hostId = guest.hostWebContents?.id
    if (typeof hostId === 'number' && Number.isInteger(hostId) && hostId > 0) {
      rendererWebContentsId = hostId
    }
  } catch {}
  const state: BrowserRouteGuestState = {
    guest,
    guestId: guest.id,
    rendererWebContentsId,
    guestAuthority: Symbol('browser-route-guest'),
    partition,
    registration: null,
    popups: null,
    isNavigationAllowed: (url) => callbacks.navigationAllowed(state, url),
    pageAuthority: null,
    navigationGranted: false,
    retirementRequested: false,
    availabilityLossReported: false,
    retirementCallback: null,
    whenDestroyed,
    resolveDestroyed,
    onNavigate: (event, url) => {
      if (!state.isNavigationAllowed(url)) {
        event.preventDefault()
      }
    },
    onRenderProcessGone: () => callbacks.retire(state),
    onDestroyed: () => {
      callbacks.retire(state)
      callbacks.release(state)
    }
  }
  return state
}

export function installBrowserRouteGuestQuarantine(
  state: BrowserRouteGuestState,
  dependencies: BrowserRouteWebContentsRegistryDependencies,
  isPopupNavigationAllowed: (url: string) => boolean,
  onPopupState?: BrowserRouteGuestPopupDependencies['onPopupState']
): void {
  const popups = createBrowserRouteGuestPopupController({
    opener: state.guest,
    partition: state.partition,
    isNavigationAllowed: isPopupNavigationAllowed,
    dependencies: {
      getPartitionForSession: (routeSession) => dependencies.getPartitionForSession(routeSession),
      reportBlockedPopup: (blocked) => dependencies.reportBlockedPopup?.(blocked),
      reportOpenedPopup: (opened) => dependencies.reportOpenedPopup?.(opened),
      onPopupState,
      popupReleased: (opener) => dependencies.popupReleased?.(opener),
      openNewTabPopup: dependencies.openNewTabPopup,
      releaseAgentLead: dependencies.releaseAgentLead,
      isAgentCommandShownHere: dependencies.isAgentCommandShownHere,
      isPersonCommandRunning: dependencies.isPersonCommandRunning
    }
  })
  state.popups = popups
  state.guest.setWindowOpenHandler(popups.windowOpenHandler)
  state.guest.on('will-navigate', state.onNavigate)
  state.guest.on('will-redirect', state.onNavigate)
  state.guest.on('render-process-gone', state.onRenderProcessGone)
  state.guest.on('destroyed', state.onDestroyed)
}

type RouteGuestNavigationState = {
  guest: Pick<WebContents, 'getURL'> & {
    session?: { extensions?: { getExtension(extensionId: string): unknown } }
  }
  navigationGranted: boolean
  registration: BrowserRoutePageGuestIdentity | null
}

export function isBrowserRouteGuestNavigationAllowed(
  state: RouteGuestNavigationState,
  rawUrl: string,
  isCurrent: () => boolean,
  allowUnregisteredBlank = true
): boolean {
  try {
    const extensionUrl = parseChromeExtensionUrl(rawUrl)
    if (extensionUrl) {
      // Same-extension page moves stay inside the route guest's own loaded extension; web pages never cross in.
      return Boolean(
        state.navigationGranted &&
        state.registration &&
        isCurrent() &&
        isSameExtensionNavigation(state.guest.getURL(), rawUrl) &&
        state.guest.session?.extensions?.getExtension(extensionUrl.extensionId)
      )
    }
    const normalized = normalizeBrowserNavigationUrl(rawUrl)
    return (
      (allowUnregisteredBlank && normalized === ORCA_BROWSER_BLANK_URL) ||
      Boolean(
        normalized &&
        !normalized.startsWith('file:') &&
        state.navigationGranted &&
        state.registration &&
        isCurrent()
      )
    )
  } catch {
    return false
  }
}

/** `state` is the registration's current guest, or undefined once it lost its page. */
export async function navigateBrowserRouteGuest(
  registration: BrowserRoutePageGuestIdentity,
  rawUrl: string,
  state: BrowserRouteGuestState | undefined,
  history?: History
): Promise<boolean> {
  const normalized = normalizeBrowserNavigationUrl(rawUrl)
  if (
    !isValidRoutePageRegistration(registration) ||
    !state?.registration ||
    !normalized ||
    normalized.startsWith('file:') ||
    !state.navigationGranted ||
    browserRoutePageKey(state.registration) !== browserRoutePageKey(registration)
  ) {
    return false
  }
  try {
    await (startBrowserPageAttach(state.guest, normalized)
      ? waitForBrowserPageReady(registration.browserPageId, state.guest)
      : ((history && startBrowserGuestHistoryRestore(state.guest, history)) ??
        state.guest.loadURL(normalized)))
    return true
  } catch {
    return false
  }
}

export function beginBrowserRouteGuestRetirement(input: {
  claim: BrowserRouteGuestLifecycleClaim
  state: BrowserRouteGuestState | undefined
  registrationMatches: () => boolean
  hasPreparedAuthority: () => boolean
  retireRegistered: (state: BrowserRouteGuestState) => void
  revokeUnregistered: (state: BrowserRouteGuestState) => void
}): Promise<void> | null {
  if (!input.state || input.state.guestAuthority !== input.claim.guestAuthority) {
    return input.claim.whenDestroyed
  }
  return retireBrowserRouteGuest({
    ...input,
    registration: input.claim.registration
  }) === 'rejected'
    ? null
    : input.state.whenDestroyed
}

export function retireBrowserRouteGuest(input: {
  registration: BrowserRoutePageGuestIdentity
  state: BrowserRouteGuestState | undefined
  registrationMatches: () => boolean
  hasPreparedAuthority: () => boolean
  retireRegistered: (state: BrowserRouteGuestState) => void
  revokeUnregistered: (state: BrowserRouteGuestState) => void
}): 'rejected' | 'retiring' | 'retired' {
  if (
    !isValidRoutePageRegistration(input.registration) ||
    !input.state ||
    !input.registrationMatches()
  ) {
    return 'rejected'
  }
  if (input.state.registration) {
    if (browserRoutePageKey(input.state.registration) !== browserRoutePageKey(input.registration)) {
      return 'rejected'
    }
    input.retireRegistered(input.state)
  } else {
    if (!input.hasPreparedAuthority()) {
      return 'rejected'
    }
    input.state.retirementRequested = true
    input.revokeUnregistered(input.state)
  }
  return isRouteGuestDestroyed(input.state.guest) ? 'retired' : 'retiring'
}

export function retireBrowserRouteGuestPage(
  state: BrowserRouteGuestState,
  dependencies: BrowserRouteWebContentsRegistryDependencies,
  revoke: () => void
): void {
  if (state.retirementRequested) {
    return
  }
  state.retirementRequested = true
  state.navigationGranted = false
  // Fence popups before the logical retirement round trip.
  state.popups?.closeAll()
  const registration = state.registration
  const pageAuthority = state.pageAuthority
  if (!registration || pageAuthority === null) {
    revoke()
    return
  }
  let started = false
  try {
    started = dependencies.retirePreparedPage({
      partition: registration.partition,
      browserPageId: registration.browserPageId,
      pageHostGeneration: registration.pageHostGeneration,
      rendererWebContentsId: registration.rendererWebContentsId,
      pageAuthority
    })
  } catch {
    // Exact guest stays revoked even if logical retirement cannot start.
  }
  if (!started) {
    revoke()
  }
}
