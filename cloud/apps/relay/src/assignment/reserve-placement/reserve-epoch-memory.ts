import { hostKey } from '../../cell/seats/shadow-seat.js'
import type { AssignmentIdentity } from '../assignment-types.js'

const ROW_FLOOR_TTL_MS = 2 * 60 * 60_000
const ROW_FLOORS_MAX = 100_000
const OWN_BOOKINGS_MAX = 100_000

type OwnBooking = { cellId: string; epoch: number }

// Epochs this director knows before, or without, a cell's feed reporting them.
export class ReserveEpochMemory {
  // Reconcile-demoted hosts must mint above their row: equal epochs cannot replace the guarded mirror.
  private readonly rowFloors = new Map<string, { epoch: number; expiresAt: number }>()
  // This director's own bookings, which the cell's feed reports only a poll or more later.
  private readonly ownBookings = new Map<string, OwnBooking>()

  raiseRowFloor(identity: AssignmentIdentity, epoch: number, now: number): void {
    const key = hostKey(identity.userId, identity.relayHostId)
    const current = this.rowFloors.get(key)
    setNewest(this.rowFloors, ROW_FLOORS_MAX, key, {
      epoch: Math.max(epoch, current?.epoch ?? 0),
      expiresAt: now + ROW_FLOOR_TTL_MS
    })
  }

  rowFloor(identity: AssignmentIdentity, now: number): number | undefined {
    const key = hostKey(identity.userId, identity.relayHostId)
    const floor = this.rowFloors.get(key)
    if (!floor) {
      return undefined
    }
    if (floor.expiresAt > now) {
      return floor.epoch
    }
    this.rowFloors.delete(key)
    return undefined
  }

  rememberBooking(identity: AssignmentIdentity, cellId: string, epoch: number): void {
    const key = hostKey(identity.userId, identity.relayHostId)
    setNewest(this.ownBookings, OWN_BOOKINGS_MAX, key, { cellId, epoch })
  }

  bookingOf(identity: AssignmentIdentity): OwnBooking | undefined {
    return this.ownBookings.get(hostKey(identity.userId, identity.relayHostId))
  }
}

// Re-inserting moves the key to the end, so the first key is always the oldest.
function setNewest<V>(map: Map<string, V>, max: number, key: string, value: V): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > max) {
    map.delete(map.keys().next().value!)
  }
}
