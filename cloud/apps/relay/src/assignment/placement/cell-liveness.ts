import { RELAY_DEFAULT_REGION, type RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import { integer, optionalInteger, relayRegion } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { RelayDatabase } from '../../database/database.js'

// Fenced but unattested home cells refuse regardless of headroom; classify separately or operators chase capacity that was never short.
type RelayHomeCellUnavailableCause = 'draining' | 'booting' | 'unheard' | 'not_ready'

export class RelayHomeCellUnavailableError extends Error {
  constructor(
    readonly cellId: string,
    readonly unavailableCause: RelayHomeCellUnavailableCause
  ) {
    super('relay_home_cell_unavailable')
  }
}

export async function cellIsLive(
  context: AssignmentStoreContext,
  database: RelayDatabase,
  cellId: string,
  now: number
): Promise<boolean> {
  if (!context.requireLiveCells) {
    return true
  }
  const rows = await database.query(
    `SELECT cell.cell_id FROM relay_cells cell
       JOIN relay_cell_runtime runtime ON runtime.cell_id = cell.cell_id
       WHERE cell.cell_id = ? AND runtime.ready = ? AND runtime.last_heartbeat_at > ?`,
    [cellId, 1, now - context.heartbeatTtlMs]
  )
  return rows.length === 1
}

export async function cellRegion(database: RelayDatabase, cellId: string): Promise<RelayRegion> {
  const row = (
    await database.query(`SELECT region FROM relay_cell_regions WHERE cell_id = ?`, [cellId])
  )[0]
  return row ? relayRegion(row, 'region') : RELAY_DEFAULT_REGION
}

// Reports which of `cellIsLive`'s conditions failed, so the rejection log
// separates an expected drain or boot from a cell whose readiness went out
// from under its hosts.
export async function homeCellUnavailableCause(
  context: AssignmentStoreContext,
  database: RelayDatabase,
  cellId: string,
  now: number
): Promise<RelayHomeCellUnavailableCause> {
  const row = (
    await database.query(
      `SELECT cell.enabled, runtime.last_heartbeat_at
         FROM relay_cells cell
         LEFT JOIN relay_cell_runtime runtime ON runtime.cell_id = cell.cell_id
         WHERE cell.cell_id = ?`,
      [cellId]
    )
  )[0]
  if (!row) {
    return 'booting'
  }
  if (integer(row, 'enabled') === 0) {
    return 'draining'
  }
  const heartbeatAt = optionalInteger(row, 'last_heartbeat_at')
  if (heartbeatAt === undefined) {
    return 'booting'
  }
  // Readiness is all that is left: `cellIsLive` already refused this cell.
  return heartbeatAt <= now - context.heartbeatTtlMs ? 'unheard' : 'not_ready'
}
