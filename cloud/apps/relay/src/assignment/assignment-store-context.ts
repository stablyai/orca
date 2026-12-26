import type { RelayDatabase } from '../database/database.js'
import type { CellReserveModes } from '../cell/reservations/cell-reserve-modes.js'
import type { AssignmentIdentityQueue } from './assignment-identity-queue.js'
import type { PlacementLoadBand } from './reserve-placement/placement-load-band.js'
import type { DeadCellVerdict } from '../cell/seats/cell-poll-reachability.js'

// What every assignment transaction and query runs against.
export type AssignmentStoreContext = {
  readonly database: RelayDatabase
  readonly now: () => number
  readonly requireLiveCells: boolean
  readonly heartbeatTtlMs: number
  readonly placementLoadBand: PlacementLoadBand | undefined
  readonly deadCellVerdict: ((cellId: string, now: number) => DeadCellVerdict | null) | undefined
  readonly activityQueue: AssignmentIdentityQueue
  readonly reserveModes: CellReserveModes
}
