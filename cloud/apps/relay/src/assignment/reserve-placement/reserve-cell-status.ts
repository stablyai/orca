import type { SeatFeedCellState } from '../../cell/seats/seat-feed-cell-state.js'
import type { PlacementCell, ReservePlacer } from './reserve-placement.js'

// A reserve-mode cell as this director's map holds it, for the reserve-aware cell-status route.
type ReserveCellStatus = {
  admitMode: 'db' | 'reserve'
  feedStatus: string
  // Reported, not enforced: callers set their own freshness bound.
  polledAgeMs: number
  incarnation: string
  draining: boolean
  controls: number
  seats: number
  // Null: the cell reports no step-5 numbers (for example before its switch file applies).
  bookings: number | null
  units: number | null
  ceiling: number | null
  intakePerSec: number | null
  free: number | null
}

export type ReserveCellStatusAnswer =
  | { ok: true; reserve: ReserveCellStatus }
  | {
      ok: false
      reason: 'placement-off' | 'map-incomplete' | 'no-feed' | 'incarnation-mismatch'
    }

export function reserveCellStatus(input: {
  state: SeatFeedCellState | undefined
  runtimeIncarnation: string | undefined
  admitMode: 'db' | 'reserve'
  // Undefined: the cell is not listed for placement.
  placement: PlacementCell | undefined
  placer: ReservePlacer
  now: number
}): ReserveCellStatusAnswer {
  const { state, placement } = input
  // An older image without these reads as no feed, never as an empty cell.
  if (
    !state ||
    !placement ||
    state.status === 'no-feed' ||
    state.incarnation === undefined ||
    state.polledAt === undefined ||
    state.draining === undefined ||
    state.reportedSeats === undefined ||
    state.reportedControls === undefined
  ) {
    return { ok: false, reason: 'no-feed' }
  }
  if (state.incarnation !== input.runtimeIncarnation) {
    return { ok: false, reason: 'incarnation-mismatch' }
  }
  return {
    ok: true,
    reserve: {
      admitMode: input.admitMode,
      feedStatus: state.status,
      polledAgeMs: input.now - state.polledAt,
      incarnation: state.incarnation,
      draining: state.draining,
      controls: state.reportedControls,
      seats: state.reportedSeats,
      bookings: state.bookings ?? null,
      units: state.units ?? null,
      ceiling: state.ceiling ?? null,
      intakePerSec: state.intake?.perSec ?? null,
      free: state.ceiling === undefined ? null : input.placer.free(placement)
    }
  }
}
