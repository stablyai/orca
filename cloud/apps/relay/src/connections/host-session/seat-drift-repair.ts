import { RELAY_CLOSE_CODE } from '@orca-cloud/relay-contract/close-codes'
import {
  SeatDriftConfirmation,
  type UnbackedSeatReason,
  unbackedSeatReason
} from '../../cell/seats/cell-seat-drift.js'
import type { CellSeat } from '../../cell/seats/cell-seat-log.js'
import { relayHostLogDigest } from '../../observability/relay-host-log-digest.js'
import type { HostSeats } from './host-seats.js'
import type { HostSession } from './host-session.js'
import { cellLogIdentity, type HostSessionContext } from './host-session-context.js'
import type { HostSessions } from './host-sessions.js'

export class SeatDriftRepair {
  private readonly drift = new SeatDriftConfirmation()

  constructor(
    private readonly context: HostSessionContext,
    private readonly sessions: HostSessions,
    private readonly seats: HostSeats
  ) {}

  // Every director mirrors this feed, so it must list exactly the live sessions. Swept on a
  // director's poll, since only directors read it; drift seen twice in a row is repaired.
  sweep(): void {
    if (!this.drift.due(this.context.now())) {
      return
    }
    const found = new Map<string, () => void>()
    for (const seat of this.seats.list()) {
      const session = this.sessions.get(seat)
      const reason = unbackedSeatReason(seat, session)
      if (!reason) {
        continue
      }
      const id = JSON.stringify([
        'seat',
        seat.userId,
        seat.relayHostId,
        seat.epoch,
        seat.generation,
        seat.joinedAt
      ])
      found.set(id, () => this.repair(seat, session, reason, 'sweep'))
    }
    for (const session of this.sessions.all()) {
      if (!session.isSeated || this.seats.seatOf(session.identity.sub, session.relayHostId)) {
        continue
      }
      const id = JSON.stringify([
        'session',
        session.identity.sub,
        session.relayHostId,
        session.generation
      ])
      found.set(id, () => {
        this.seats.join(session)
        this.logDrift(session.relayHostId, {
          kind: 'unlisted-session',
          via: 'sweep',
          sessionEpoch: session.assignmentEpoch
        })
      })
    }
    for (const id of this.drift.confirm([...found.keys()])) {
      found.get(id)!()
    }
  }

  // Leaves the stale seat as moved (no rejoin from memory at its epoch), then lists the live
  // session, if any, as it really is. The leave carries the stale seat's own generation, so the
  // generation rule cannot drop it.
  repair(
    seat: CellSeat,
    session: HostSession | null,
    reason: UnbackedSeatReason,
    via: 'sweep' | 'demote'
  ): void {
    this.seats.leaveSeat(seat, RELAY_CLOSE_CODE.WRONG_CELL)
    const relisted = session !== null && session.isSeated
    if (relisted) {
      this.seats.join(session)
    }
    this.logDrift(seat.relayHostId, {
      kind: 'unbacked-seat',
      via,
      reason,
      seatEpoch: seat.epoch,
      seatGeneration: seat.generation,
      seatAgeMs: this.context.now() - seat.joinedAt,
      ...(session
        ? {
            sessionEpoch: session.assignmentEpoch,
            sessionGeneration: session.generation,
            sessionState: session.state
          }
        : {}),
      relisted
    })
  }

  private logDrift(relayHostId: string, detail: Record<string, unknown>): void {
    console.warn(
      JSON.stringify({
        event: 'orca_relay_cell_seat_log_drift',
        ...cellLogIdentity(this.context),
        relayHostIdDigest: relayHostLogDigest(relayHostId),
        ...detail
      })
    )
  }
}
