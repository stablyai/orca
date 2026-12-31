import type { ReactNode } from 'react'
import { createListenerSet } from '#shared/collections/listener-set'

/**
 * Top to bottom: Back, the screen's own buttons, the terminal's keys in the free middle, a list's
 * tools, Home's tabs, then the one main action.
 */
export const SIDE_RAIL_SLOTS = ['top', 'actions', 'keys', 'tools', 'tabs', 'main'] as const
export type SideRailSlot = (typeof SIDE_RAIL_SLOTS)[number]
type Owner = symbol
/** `node` is what the rail draws; null for a screen that places its own in the slot's host. */
export type SideRailClaim = { owner: Owner; slot: SideRailSlot; node: ReactNode }

/** Which claims show: a page opened over a list brings its own bar, so tools claimed before it are the list's, underneath. */
export function shownClaims(
  claims: readonly SideRailClaim[],
  slots: readonly SideRailSlot[]
): SideRailClaim[] {
  const bar = claims.map((claim) => claim.slot).lastIndexOf('top')
  return claims.filter(({ slot }, at) => {
    if (!slots.includes(slot)) {
      return false
    }
    if (slot === 'tools') {
      return at > bar
    }
    const last = claims.map((claim) => claim.slot).lastIndexOf(slot)
    return at === last && (at >= bar || (slot !== 'main' && slot !== 'actions'))
  })
}

export function createSideRailStore() {
  let claims: readonly SideRailClaim[] = []
  let grounds: readonly { owner: Owner; color: string }[] = []
  let slots: readonly SideRailSlot[] = []
  const hosts = new Map<SideRailSlot, Element>()
  const listeners = createListenerSet()
  return {
    subscribe: listeners.subscribe,
    read: () => claims,
    readGround: () => grounds.at(-1)?.color ?? null,
    /** Updates in place, so a screen's rerender never moves or remounts its buttons. */
    show: (claim: SideRailClaim) => {
      claims = claims.some((one) => one.owner === claim.owner)
        ? claims.map((one) => (one.owner === claim.owner ? claim : one))
        : [...claims, claim]
      listeners.notify()
    },
    // Only the screen that showed it takes it down, so a screen leaving never hides its successor's.
    hide: (owner: Owner) => {
      if (claims.some((one) => one.owner === owner)) {
        claims = claims.filter((one) => one.owner !== owner)
        listeners.notify()
      }
    },
    showGround: (owner: Owner, color: string) => {
      grounds = grounds.some((one) => one.owner === owner)
        ? grounds.map((one) => (one.owner === owner ? { owner, color } : one))
        : [...grounds, { owner, color }]
      listeners.notify()
    },
    hideGround: (owner: Owner) => {
      grounds = grounds.filter((one) => one.owner !== owner)
      listeners.notify()
    },
    /** The slots the strip has room for. */
    setSlots: (next: readonly SideRailSlot[]) => {
      slots = next
      listeners.notify()
    },
    setHost: (slot: SideRailSlot, host: Element | null) => {
      if ((hosts.get(slot) ?? null) !== host) {
        if (host) {
          hosts.set(slot, host)
        } else {
          hosts.delete(slot)
        }
        listeners.notify()
      }
    },
    /** Where this owner may place its own buttons; null while they do not show. */
    hostOf: (owner: Owner): Element | null => {
      const claim = shownClaims(claims, slots).find((one) => one.owner === owner)
      return (claim && hosts.get(claim.slot)) ?? null
    }
  }
}

export type SideRailStore = ReturnType<typeof createSideRailStore>
