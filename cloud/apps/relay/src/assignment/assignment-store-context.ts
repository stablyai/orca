import type { RelayDatabase } from '../database/database.js'
import type { CellReserveModes } from '../cell/reservations/cell-reserve-modes.js'

// What every assignment transaction and query runs against.
export type AssignmentStoreContext = {
  readonly database: RelayDatabase
  readonly now: () => number
  readonly requireLiveCells: boolean
  readonly heartbeatTtlMs: number
  readonly reserveModes: CellReserveModes
}
