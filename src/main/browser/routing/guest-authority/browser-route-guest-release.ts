import {
  browserRoutePageKey,
  type BrowserRoutePageAuthorityRetirement,
  type BrowserRoutePageGuestIdentity
} from './browser-route-page-authority'
import {
  isRouteGuestDestroyed,
  isRouteGuestOwnedByRenderer,
  isValidRoutePageRegistration,
  isValidRoutePageRetirement
} from './browser-route-guest-guard'
import { retireBrowserRouteGuest } from './browser-route-guest-lifecycle'
import type { BrowserRouteGuestState } from './browser-route-webcontents-state'

const MAX_DESTROYED_GUEST_HISTORY = 512

export type DestroyedBrowserRouteGuest = Readonly<{
  partition: string
  rendererWebContentsId: number
  pageKey: string | null
}>

export function releaseBrowserRouteGuest(
  state: BrowserRouteGuestState,
  guests: Map<number, BrowserRouteGuestState>,
  guestsByPage: Map<string, BrowserRouteGuestState>,
  destroyedGuests?: Map<number, DestroyedBrowserRouteGuest>
): void {
  if (guests.get(state.guestId) === state) {
    guests.delete(state.guestId)
  }
  if (state.registration) {
    const pageKey = browserRoutePageKey(state.registration)
    if (guestsByPage.get(pageKey) === state) {
      guestsByPage.delete(pageKey)
    }
  }
  if (destroyedGuests && state.rendererWebContentsId !== null) {
    destroyedGuests.delete(state.guestId)
    destroyedGuests.set(state.guestId, {
      partition: state.partition,
      rendererWebContentsId: state.rendererWebContentsId,
      pageKey: state.registration ? browserRoutePageKey(state.registration) : null
    })
    if (destroyedGuests.size > MAX_DESTROYED_GUEST_HISTORY) {
      const oldest = destroyedGuests.keys().next().value
      if (oldest !== undefined) {
        destroyedGuests.delete(oldest)
      }
    }
  }
  try {
    state.guest.off('will-navigate', state.onNavigate)
  } catch {}
  try {
    state.guest.off('will-redirect', state.onNavigate)
  } catch {}
  try {
    state.guest.off('render-process-gone', state.onRenderProcessGone)
  } catch {}
  try {
    state.guest.off('destroyed', state.onDestroyed)
  } catch {}
  state.popups?.dispose()
  state.popups = null
  const callback = state.retirementCallback
  state.retirementCallback = null
  state.resolveDestroyed()
  if (callback) {
    try {
      callback()
    } catch {}
  }
}

export function retireObservedBrowserRouteGuest(input: {
  registration: BrowserRoutePageGuestIdentity
  state: BrowserRouteGuestState | undefined
  destroyedGuests: ReadonlyMap<number, DestroyedBrowserRouteGuest>
  registrationMatches: (state: BrowserRouteGuestState) => boolean
  hasPreparedAuthority: () => boolean
  retireRegistered: (state: BrowserRouteGuestState) => void
  revokeUnregistered: (state: BrowserRouteGuestState) => void
}): Promise<void> | null {
  const { registration, state } = input
  if (!isValidRoutePageRegistration(registration)) {
    return null
  }
  const pageKey = browserRoutePageKey(registration)
  if (state) {
    if (state.registration && browserRoutePageKey(state.registration) !== pageKey) {
      return null
    }
    if (state.retirementRequested) {
      const matchesRetiring =
        input.registrationMatches(state) ||
        (isRouteGuestDestroyed(state.guest) &&
          state.guestId === registration.webContentsId &&
          state.partition === registration.partition &&
          state.rendererWebContentsId === registration.rendererWebContentsId)
      return matchesRetiring ? state.whenDestroyed : null
    }
    return retireBrowserRouteGuest({
      registration,
      state,
      registrationMatches: () => input.registrationMatches(state),
      hasPreparedAuthority: input.hasPreparedAuthority,
      retireRegistered: input.retireRegistered,
      revokeUnregistered: input.revokeUnregistered
    }) === 'rejected'
      ? null
      : state.whenDestroyed
  }
  const destroyed = input.destroyedGuests.get(registration.webContentsId)
  if (
    destroyed &&
    destroyed.partition === registration.partition &&
    destroyed.rendererWebContentsId === registration.rendererWebContentsId &&
    (destroyed.pageKey === null || destroyed.pageKey === pageKey)
  ) {
    return Promise.resolve()
  }
  return null
}

export function retireBrowserRouteRendererGuests(input: {
  rendererWebContentsId: number
  guests: Iterable<BrowserRouteGuestState>
  retireGuest: (state: BrowserRouteGuestState) => void
  retirePreparedPages: (rendererWebContentsId: number) => void
}): void {
  if (!Number.isInteger(input.rendererWebContentsId) || input.rendererWebContentsId <= 0) {
    return
  }
  for (const state of input.guests) {
    if (isRouteGuestOwnedByRenderer(state.guest, state.registration, input.rendererWebContentsId)) {
      input.retireGuest(state)
    }
  }
  try {
    input.retirePreparedPages(input.rendererWebContentsId)
  } catch {
    // Attached guests stay revoked even if logical owner cleanup is unavailable.
  }
}

export function retireBrowserRoutePageAuthority(
  retirement: BrowserRoutePageAuthorityRetirement,
  guestsByPage: ReadonlyMap<string, BrowserRouteGuestState>,
  revokeGuest: (state: BrowserRouteGuestState) => void
): boolean {
  if (!isValidRoutePageRetirement(retirement)) {
    return true
  }
  const state = guestsByPage.get(browserRoutePageKey(retirement))
  if (
    !state?.registration ||
    state.pageAuthority !== retirement.pageAuthority ||
    browserRoutePageKey(state.registration) !== browserRoutePageKey(retirement)
  ) {
    return true
  }
  if (state.retirementCallback) {
    return false
  }
  state.retirementRequested = true
  state.retirementCallback = retirement.onRetired
  revokeGuest(state)
  return isRouteGuestDestroyed(state.guest)
}
