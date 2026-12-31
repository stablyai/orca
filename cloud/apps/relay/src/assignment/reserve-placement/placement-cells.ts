import type { ShadowSeatDirectory } from '../../cell/seats/shadow-seat-directory.js'
import type { SeatFeedCell } from '../../cell/seats/shadow-seat-poller.js'
import type { PlacementCell } from './reserve-placement.js'

// The listed cells as the map holds them now, in the shape the placer picks from.
export function placementCells(
  directory: ShadowSeatDirectory,
  cells: readonly SeatFeedCell[],
  dryRun: boolean
): PlacementCell[] {
  return cells.flatMap((cell) => {
    const state = directory.cellState(cell.cellId)
    if (!state) {
      return []
    }
    const reserve = directory.placementModeOf(cell.cellId) === 'reserve'
    return [
      {
        cellId: cell.cellId,
        region: cell.region,
        // A dry run asks every step-5 cell, so the shadow covers cells still in database mode.
        reserve: dryRun ? state.ceiling !== undefined : reserve,
        general: cell.general === true && state.status === 'live',
        draining: state.draining === true,
        polledAt: state.status === 'live' ? (state.polledAt ?? null) : null,
        seats: Math.max(0, (state.units ?? state.reportedSeats ?? 0) - (state.bookings ?? 0)),
        bookings: state.bookings ?? 0,
        ...(state.ceiling === undefined ? {} : { ceiling: state.ceiling }),
        intakePerSec: state.intake?.perSec ?? 0,
        intakeTokens: state.intake?.tokens ?? 0
      }
    ]
  })
}
