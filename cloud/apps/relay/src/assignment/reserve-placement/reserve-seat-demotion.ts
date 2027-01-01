import type { CellReserveClient } from '../../cell/reservations/cell-reserve-client.js'
import type { OutrankedSeat, ShadowSeat } from '../../cell/seats/shadow-seat.js'
import type { ShadowSeatDirectory } from '../../cell/seats/shadow-seat-directory.js'
import type { SeatFeedCell } from '../../cell/seats/shadow-seat-poller.js'
import { relayHostLogDigest } from '../../observability/relay-host-log-digest.js'
import type { AssignmentIdentity } from '../assignment-types.js'

export type DemotedSeat = AssignmentIdentity & { cellId: string; epoch: number; joinedAt: number }
export type DemoteVia = 'reconcile' | 'placement' | 'feed'

// Asks cells to give up seats that a newer seat or row has replaced.
export class ReserveSeatDemotion {
  constructor(
    private readonly input: {
      directory: ShadowSeatDirectory
      cells: () => readonly SeatFeedCell[]
      client: CellReserveClient
    },
    private readonly log: (line: string) => void,
    private readonly onSuperseded: () => void
  ) {}

  // Fire-and-forget; the cell checks the seat's epoch and join itself. False: no such cell listed.
  demote(seat: DemotedSeat, via: DemoteVia): boolean {
    const cell = this.input.cells().find((entry) => entry.cellId === seat.cellId)
    if (!cell) {
      return false
    }
    void this.input.client
      .demote(cell, {
        v: 1,
        userId: seat.userId,
        relayHostId: seat.relayHostId,
        epoch: seat.epoch,
        joinedAt: seat.joinedAt
      })
      .then((outcome) => this.logOutcome(seat, via, outcome))
      .catch(() => console.warn('[orca-relay] reserve demote outcome not recorded'))
    return true
  }

  // Supersede mapped reserve seats at placement; cells check epoch/join so stale maps only miss old seats.
  supersedeOlderSeats(
    identity: AssignmentIdentity,
    seats: readonly ShadowSeat[],
    placed: { cellId: string; epoch: number }
  ): void {
    for (const seat of seats) {
      if (seat.cellId === placed.cellId || seat.epoch >= placed.epoch) {
        continue
      }
      if (this.input.directory.admitModeOf(seat.cellId) !== 'reserve') {
        continue
      }
      this.supersede({ ...identity, ...seat }, placed.cellId, 'placement')
    }
  }

  // Feed supersedes half-open seats the booking map missed; otherwise they linger until 75s silence close.
  supersedeOutranked(seat: OutrankedSeat): void {
    this.supersede(seat, seat.byCellId, 'feed')
  }

  private supersede(seat: DemotedSeat, toCellId: string, via: 'placement' | 'feed'): void {
    if (!this.demote(seat, via)) {
      return
    }
    this.onSuperseded()
    this.log(
      JSON.stringify({
        event: 'orca_relay_reserve_supersede',
        relayHostIdDigest: relayHostLogDigest(seat.relayHostId),
        fromCellId: seat.cellId,
        toCellId,
        via
      })
    )
  }

  // The cell repairs its own feed when it refuses a seat it still lists; this only records the answer.
  private logOutcome(seat: DemotedSeat, via: DemoteVia, outcome: string | null): void {
    this.log(
      JSON.stringify({
        event: 'orca_relay_reserve_demote_outcome',
        via,
        cellId: seat.cellId,
        epoch: seat.epoch,
        relayHostIdDigest: relayHostLogDigest(seat.relayHostId),
        outcome: outcome ?? 'unreachable'
      })
    )
  }
}
