import { RELAY_CLOSE_CODE } from '@orca-cloud/relay-contract/close-codes'
import type {
  ReserveOutcome,
  ReserveRequest
} from '../../cell/reservations/cell-reserve-contract.js'
import { inReserveMode } from './cell-reserve-admission.js'
import type { HostDrains } from './host-drains.js'
import type { HostSeats } from './host-seats.js'
import {
  hostSessionKey,
  type HostSessionContext,
  type RelayIdentityKey
} from './host-session-context.js'
import type { SeatDemotions } from './seat-demotions.js'

// A leaver that closed for these reasons was moved off this cell; it may not rejoin from memory.
const NO_REJOIN_CLOSE_CODES: ReadonlySet<number> = new Set([
  RELAY_CLOSE_CODE.DRAINING,
  RELAY_CLOSE_CODE.WRONG_CELL
])

// What this cell may admit from memory: bookings, and seats it holds or lately held.
export class ReserveSeating {
  constructor(
    private readonly context: HostSessionContext,
    private readonly seats: HostSeats,
    private readonly demotions: SeatDemotions,
    private readonly drains: HostDrains
  ) {}

  counts(): {
    bookings: number
    intake: { perSec: number; burst: number; tokens: number }
  } | null {
    const book = this.context.reserveAdmission?.book
    return book ? { bookings: book.count(), intake: book.intakeSnapshot() } : null
  }

  reserve(request: ReserveRequest): ReserveOutcome[] {
    const { config, reserveAdmission: admission } = this.context
    if (config.role !== 'cell' || !admission || (request.dryRun && !admission.dryRunEnabled())) {
      return request.items.map(() => ({ outcome: 'off' }))
    }
    if (!request.dryRun) {
      admission.directorContact?.()
    }
    const cell = {
      mode: admission.mode(),
      draining: this.drains.isCellDraining(),
      seatedEpoch: (userId: string, relayHostId: string) => {
        const seat = this.seats.seatOf(userId, relayHostId)
        return seat && !this.demotions.hasSeat(hostSessionKey(userId, relayHostId))
          ? seat.epoch
          : undefined
      }
    }
    return request.items.map((item) => {
      const outcome = admission.book.reserve(request.directorId, item, cell, request.dryRun)
      if (outcome.outcome === 'ok' && !request.dryRun) {
        this.seats.book(request.directorId, item)
      }
      return outcome
    })
  }

  // The upgrade's view: a booked host claims its unit up to the hard cap, and neither a booked
  // nor a recently seated host needs the database, so the pool-pressure shed skips them.
  admissionFor(identity: RelayIdentityKey): 'booked' | 'seated' | null {
    if (!inReserveMode(this.context)) {
      return null
    }
    if (this.context.reserveAdmission!.book.has(identity.userId, identity.relayHostId)) {
      return 'booked'
    }
    const seat = this.seats.seatOf(identity.userId, identity.relayHostId)
    const left = this.seats.recentlyLeftOf(identity.userId, identity.relayHostId)
    return seat || (left && !NO_REJOIN_CLOSE_CODES.has(left.closeCode ?? 0)) ? 'seated' : null
  }

  // Seated here at this epoch, or left here at it within 10 minutes for a reason that
  // did not move the host away.
  seatedHereAt(userId: string, relayHostId: string, epoch: number): boolean {
    if (this.drains.hasToldHost(relayHostId)) {
      return false
    }
    if (this.demotions.hasSeat(hostSessionKey(userId, relayHostId))) {
      return false
    }
    const seat = this.seats.seatOf(userId, relayHostId)
    if (seat) {
      return seat.epoch === epoch
    }
    const left = this.seats.recentlyLeftOf(userId, relayHostId)
    return (
      left !== undefined &&
      left.epoch === epoch &&
      !NO_REJOIN_CLOSE_CODES.has(left.closeCode ?? 0)
    )
  }
}
