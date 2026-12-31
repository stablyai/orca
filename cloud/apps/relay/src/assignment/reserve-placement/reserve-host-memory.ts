import type { RecentlyLeftSeat, ShadowSeat } from '../../cell/seats/shadow-seat.js'
import type { ShadowSeatDirectory } from '../../cell/seats/shadow-seat-directory.js'
import type { AssignmentIdentity } from '../assignment-types.js'
import type { ReserveEpochMemory } from './reserve-epoch-memory.js'

// A leaver may rejoin its cell from memory this long, as the cell itself allows.
const STICKY_RECENT_MS = 10 * 60_000

// What this director knows about one host without reading the database.
export type HostMemory = {
  seats: readonly ShadowSeat[]
  // Its latest leave within the sticky window, whatever the reason.
  left: RecentlyLeftSeat | undefined
  // The row epoch a reconcile demoted the host for, or 0.
  rowFloor: number
  // From seats, leave, reported booking and row floor; not from this director's own booking.
  epochs: readonly number[]
  // The draining cell the host is re-asking off, if any.
  drainedFrom: string | undefined
}

export function recallHost(
  directory: ShadowSeatDirectory,
  epochMemory: ReserveEpochMemory,
  identity: AssignmentIdentity,
  now: number
): HostMemory {
  const { userId, relayHostId } = identity
  const seats = directory.seatsOf(userId, relayHostId)
  const left = directory
    .recentlyLeftOf(userId, relayHostId, now)
    .findLast((entry) => now - entry.at <= STICKY_RECENT_MS)
  const booking = directory.bookingOf(userId, relayHostId)
  const rowFloor = epochMemory.rowFloor(identity, now)
  const grants = [...seats, ...(left ? [left] : []), ...(booking ? [booking] : [])]
  const own = epochMemory.bookingOf(identity)
  return {
    seats,
    left,
    rowFloor: rowFloor ?? 0,
    epochs: [...grants.map((grant) => grant.epoch), ...(rowFloor === undefined ? [] : [rowFloor])],
    drainedFrom: drainSource(directory, own ? [...grants, own] : grants)
  }
}

// Key drain re-asks by newest grant’s cell: zero-grace hosts redial before leave reaches the map, while feed already says draining.
function drainSource(
  directory: ShadowSeatDirectory,
  grants: readonly { cellId: string; epoch: number; state?: string }[]
): string | undefined {
  let newest: (typeof grants)[number] | undefined
  for (const grant of grants) {
    if (!newest || grant.epoch > newest.epoch) {
      newest = grant
    }
  }
  if (!newest) {
    return undefined
  }
  const drained =
    newest.state === 'drain-only' || directory.cellState(newest.cellId)?.draining === true
  return drained ? newest.cellId : undefined
}
