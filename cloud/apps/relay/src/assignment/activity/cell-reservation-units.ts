import { integer } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import { commitWithFinalWrite, type RelayDatabase } from '../../database/database.js'

// Clamped at zero on release; an increase that would pass capacity changes no row.
const CELL_RESERVATION_UPDATE = `UPDATE relay_cells SET reserved_requests =
     CASE WHEN reserved_requests + ? < 0 THEN 0 ELSE reserved_requests + ? END,
     updated_at = ?
   WHERE cell_id = ?
     AND (? <= 0 OR reserved_requests + ? <= capacity_requests)
   RETURNING cell_id`

export async function adjustCellReservation(
  context: AssignmentStoreContext,
  database: RelayDatabase,
  cellId: string,
  delta: number
): Promise<void> {
  const row = (
    await database.queryLocked(`SELECT * FROM relay_cells WHERE cell_id = ?`, [cellId])
  )[0]
  if (!row) {
    throw new Error('assigned_cell_missing')
  }
  const next = integer(row, 'reserved_requests') + delta
  if (next > integer(row, 'capacity_requests')) {
    throw new Error('relay_capacity_exhausted')
  }
  await database.query(
    `UPDATE relay_cells SET reserved_requests =
         CASE WHEN reserved_requests + ? < 0 THEN 0 ELSE reserved_requests + ? END,
         updated_at = ? WHERE cell_id = ?`,
    [delta, delta, context.now(), cellId]
  )
}

export async function adjustCellReservationAtomically(
  context: AssignmentStoreContext,
  database: RelayDatabase,
  cellId: string,
  delta: number
): Promise<void> {
  const rows = await database.query(CELL_RESERVATION_UPDATE, [
    delta,
    delta,
    context.now(),
    cellId,
    delta,
    delta
  ])
  if (rows.length === 0) {
    await refuseCellReservation(database, cellId)
  }
}

// Commit with the final cell write in one round trip or its lock lasts across the remote reply.
export async function commitCellReservationAtomically(
  context: AssignmentStoreContext,
  transaction: RelayDatabase,
  cellId: string,
  delta: number
): Promise<void> {
  const params = [delta, delta, context.now(), cellId, delta, delta]
  if (!(await commitWithFinalWrite(transaction, CELL_RESERVATION_UPDATE, params))) {
    await refuseCellReservation(transaction, cellId)
  }
}

// Unguarded by capacity: these hosts are already connected to the cell.
export async function commitCellReservationDelta(
  context: AssignmentStoreContext,
  cellId: string,
  delta: number
): Promise<void> {
  if (delta === 0) {
    return
  }
  await context.database.query(
    `UPDATE relay_cells SET reserved_requests =
         CASE WHEN reserved_requests + ? < 0 THEN 0 ELSE reserved_requests + ? END,
         updated_at = ?
       WHERE cell_id = ?`,
    [delta, delta, context.now(), cellId]
  )
}

async function refuseCellReservation(database: RelayDatabase, cellId: string): Promise<never> {
  const cell = (
    await database.query(`SELECT cell_id FROM relay_cells WHERE cell_id = ?`, [cellId])
  )[0]
  if (!cell) {
    throw new Error('assigned_cell_missing')
  }
  throw new Error('relay_capacity_exhausted')
}
