import type {
  BrowserRouteGuestLifecycleClaim,
  BrowserRoutePageGuestIdentity
} from './browser-route-page-authority'
import type { BrowserRouteGuestPopupController } from './browser-route-guest-popup-window-options'

export type BrowserRouteGuestPopupSnapshot = Readonly<{
  browserPageId: string
  webContentsId: number
  url: string
  title: string
  loading: boolean
  revision: number
}>

export type BrowserRouteGuestPopupStateEvent = BrowserRouteGuestPopupSnapshot &
  Readonly<{
    openerWebContentsId: number
    state: 'open' | 'closed'
  }>

export type BrowserRoutePagePopupStateEvent = BrowserRouteGuestPopupStateEvent &
  Readonly<{ registration: BrowserRoutePageGuestIdentity }>

export function resolveLiveBrowserRoutePopups<
  TState extends { guestAuthority: unknown; popups: BrowserRouteGuestPopupController | null }
>(
  guests: ReadonlyMap<number, TState>,
  claim: BrowserRouteGuestLifecycleClaim,
  isCurrent: (state: TState) => boolean
): BrowserRouteGuestPopupController | null {
  const state = guests.get(claim.registration.webContentsId)
  return state && state.guestAuthority === claim.guestAuthority && isCurrent(state)
    ? state.popups
    : null
}

export function createBrowserRoutePopupRegistryAccess<
  TState extends { guestAuthority: unknown; popups: BrowserRouteGuestPopupController | null }
>(
  guests: ReadonlyMap<number, TState>,
  isCurrent: (state: TState, registration: BrowserRoutePageGuestIdentity) => boolean
) {
  const resolve = (claim: BrowserRouteGuestLifecycleClaim) =>
    resolveLiveBrowserRoutePopups(guests, claim, (state) => isCurrent(state, claim.registration))
  return {
    listPopups: (claim: BrowserRouteGuestLifecycleClaim) => resolve(claim)?.listPopups() ?? [],
    hasPopup: (claim: BrowserRouteGuestLifecycleClaim, popupPageId: string) =>
      resolve(claim)?.hasPopup(popupPageId) ?? false,
    closePopup: (
      claim: BrowserRouteGuestLifecycleClaim,
      popupPageId: string,
      signal?: AbortSignal
    ) => resolve(claim)?.closePopup(popupPageId, signal) ?? Promise.resolve(false)
  }
}

/** Keyed subscriber hub for route-guest popup lifecycle events. */
export class BrowserRoutePopupStateNotifier {
  private readonly listeners = new Map<
    string,
    Set<(event: BrowserRoutePagePopupStateEvent) => void>
  >()

  watch(
    browserPageId: string,
    listener: (event: BrowserRoutePagePopupStateEvent) => void
  ): () => void {
    let set = this.listeners.get(browserPageId)
    if (!set) {
      set = new Set()
      this.listeners.set(browserPageId, set)
    }
    set.add(listener)
    return () => {
      const current = this.listeners.get(browserPageId)
      if (!current) {
        return
      }
      current.delete(listener)
      if (current.size === 0) {
        this.listeners.delete(browserPageId)
      }
    }
  }

  emit(
    registration: BrowserRoutePageGuestIdentity | null,
    event: BrowserRouteGuestPopupStateEvent
  ): void {
    if (!registration) {
      return
    }
    const set = this.listeners.get(registration.browserPageId)
    if (!set || set.size === 0) {
      return
    }
    const payload: BrowserRoutePagePopupStateEvent = Object.freeze({ ...event, registration })
    for (const listener of set) {
      try {
        listener(payload)
      } catch {}
    }
  }
}
