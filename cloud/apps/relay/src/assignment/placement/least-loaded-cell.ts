import { RELAY_DEFAULT_REGION, type RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import { cellFromRow, type CellRow, integer, relayRegion, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import { connectionHeadroomByCell } from './cell-connection-headroom.js'
import { cellAdmissionStates } from '../../cell/admission/cell-admission-selector.js'
import type { RelayDatabase, SqlRow } from '../../database/database.js'

export async function leastLoadedCell(
  context: AssignmentStoreContext,
  database: RelayDatabase,
  // Required: the one caller has already locked the inventory it selects from,
  // and an optional parameter left a second fleet-wide lock reachable here.
  rows: SqlRow[],
  preferredRegion: RelayRegion,
  // Ordinary placement spills globally; isolated incumbents exhaust their own region before a separate cross-region tier.
  regionMode: 'prefer' | 'require' = 'prefer'
): Promise<CellRow | null> {
  const regions = new Map(
    (await database.query(`SELECT cell_id, region FROM relay_cell_regions`)).map((row) => [
      text(row, 'cell_id'),
      relayRegion(row, 'region')
    ])
  )
  const admission = await cellAdmissionStates(database)
  const runtimeLoad = context.requireLiveCells
    ? new Map(
        (
          await database.query(
            `SELECT cell_id, observed_requests FROM relay_cell_runtime
               WHERE ready = ? AND last_heartbeat_at > ?`,
            [1, context.now() - context.heartbeatTtlMs]
          )
        ).map((row) => [text(row, 'cell_id'), integer(row, 'observed_requests')])
      )
    : null
  const connectionHeadroom = await connectionHeadroomByCell(context, database)
  // The database pool: a reserve-mode cell takes only the bookings it admits itself. Unknown
  // keeps the last set read (stale), not none: placement must not stop with a slow read.
  const reserveCells =
    (await context.reserveModes.reserveModeCells(database)) ??
    context.reserveModes.lastReadCells ??
    new Set<string>()
  const candidates = rows.filter((row) => {
    const cellId = text(row, 'cell_id')
    return (
      // A reserve cell whose own feed says it admits through the database again (its dead-man
      // tripped, or a flip back finished) takes placements; the census sweeps still skip it.
      (!reserveCells.has(cellId) || context.reserveModes.reserveCellAdmitsDatabase(cellId)) &&
      admission.get(cellId) === 'general' &&
      integer(row, 'reserved_requests') < integer(row, 'capacity_requests') &&
      (!runtimeLoad || runtimeLoad.has(cellId)) &&
      connectionHeadroom.get(cellId) !== false
    )
  })
  const loadRatio = (row: SqlRow) =>
    (integer(row, 'reserved_requests') +
      (runtimeLoad?.get(text(row, 'cell_id')) ?? integer(row, 'observed_requests'))) /
    integer(row, 'capacity_requests')
  const ranked = candidates
    .map((row) => ({ row, cellId: text(row, 'cell_id'), loadRatio: loadRatio(row) }))
    .sort(
      (left, right) => left.loadRatio - right.loadRatio || left.cellId.localeCompare(right.cellId)
    )
  const preferred = ranked.filter(
    (candidate) => (regions.get(candidate.cellId) ?? RELAY_DEFAULT_REGION) === preferredRegion
  )
  const pool = regionMode === 'require' || preferred.length > 0 ? preferred : ranked
  const selected = context.placementLoadBand
    ? context.placementLoadBand.pick(pool, context.now())
    : pool[0]
  return selected
    ? cellFromRow(selected.row, regions.get(selected.cellId) ?? RELAY_DEFAULT_REGION)
    : null
}
