import type { MobileNativeChatDraftDestination } from './mobile-native-chat-draft-destination'

// Indexed per scope for O(1) capacity reads and per destination so redirects/closes update in O(1).
type ReservationEntry = {
  readonly destination: MobileNativeChatDraftDestination
  bucketOwner: MobileNativeChatDraftDestination
  scope: string
  active: boolean
  count: number
}

const byScope = new Map<string, number>()
const byDestination = new Map<MobileNativeChatDraftDestination, Set<ReservationEntry>>()

function adjustScope(scope: string, delta: number): void {
  const next = (byScope.get(scope) ?? 0) + delta
  if (next > 0) {
    byScope.set(scope, next)
  } else {
    byScope.delete(scope)
  }
}

function attachToDestination(
  owner: MobileNativeChatDraftDestination,
  entry: ReservationEntry
): void {
  const terminal = owner.terminal
  let bucket = byDestination.get(terminal)
  if (!bucket) {
    bucket = new Set()
    byDestination.set(terminal, bucket)
  }
  entry.bucketOwner = terminal
  bucket.add(entry)
}

export function countNativeChatDraftImagesInFlight(scope: string | null): number {
  return scope ? (byScope.get(scope) ?? 0) : 0
}

/** Keeps scope totals accurate in O(1) when an edit draft redirects or closes. */
export function syncNativeChatDraftImageReservations(
  destination: MobileNativeChatDraftDestination,
  redirectedTo?: MobileNativeChatDraftDestination
): void {
  const entries = byDestination.get(destination)
  if (!entries) {
    return
  }
  byDestination.delete(destination)
  const target = redirectedTo?.terminal
  for (const entry of entries) {
    const nextActive = entry.destination.active
    const nextScope = entry.destination.scope
    if (entry.count > 0 && entry.active && (!nextActive || entry.scope !== nextScope)) {
      adjustScope(entry.scope, -entry.count)
      if (nextActive) {
        adjustScope(nextScope, entry.count)
      }
    }
    entry.active = nextActive
    entry.scope = nextScope
    if (target && nextActive) {
      attachToDestination(target, entry)
    }
  }
}

export type NativeChatDraftImageReservation = {
  readonly add: (delta: number) => void
  readonly countOtherInFlight: () => number
  readonly release: () => void
}

export function createNativeChatDraftImageReservation(
  destination: MobileNativeChatDraftDestination
): NativeChatDraftImageReservation {
  const entry: ReservationEntry = {
    destination,
    bucketOwner: destination.terminal,
    scope: destination.scope,
    active: destination.active,
    count: 0
  }
  let released = false
  attachToDestination(destination, entry)
  return {
    add: (delta) => {
      if (released) {
        return
      }
      const next = Math.max(0, entry.count + delta)
      const applied = next - entry.count
      entry.count = next
      if (entry.active && applied !== 0) {
        adjustScope(entry.scope, applied)
      }
    },
    countOtherInFlight: () => {
      const total = countNativeChatDraftImagesInFlight(destination.scope)
      const mine = entry.active && entry.scope === destination.scope ? entry.count : 0
      return Math.max(0, total - mine)
    },
    release: () => {
      if (released) {
        return
      }
      released = true
      if (entry.active && entry.count > 0) {
        adjustScope(entry.scope, -entry.count)
      }
      entry.count = 0
      const bucket = byDestination.get(entry.bucketOwner)
      if (bucket) {
        bucket.delete(entry)
        if (bucket.size === 0) {
          byDestination.delete(entry.bucketOwner)
        }
      }
    }
  }
}
