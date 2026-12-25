import {
  RELAY_DEFAULT_REGION,
  RELAY_REGIONS,
  type RelayRegion
} from '@orca-cloud/relay-contract/relay-regions'
import {
  integer,
  optionalInteger,
  optionalRelayRegion,
  optionalText,
  text
} from '../assignment/assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment/assignment-store-context.js'
import type { SeatFeedCell } from './seats/shadow-seat-directory.js'
import { EDGE_CELL_ID } from '../edge-relay.js'

export type RelayRegionCatalogEntry = {
  region: RelayRegion
  probeOrigins: string[]
}

// Every cell, enabled or not: an existing-only cell still seats hosts. Liveness is
// placement's own rule (ready, heartbeat within heartbeatTtlMs).
export async function seatFeedCells(context: AssignmentStoreContext): Promise<SeatFeedCell[]> {
  const now = context.now()
  const rows = await context.database.query(
    `SELECT cell.cell_id, cell.cell_url, cell.capacity_requests, region.region,
              admission.admission_state, admission.roll_isolated_at, runtime.ready,
              runtime.last_heartbeat_at, runtime.cell_incarnation
       FROM relay_cells cell
       LEFT JOIN relay_cell_regions region ON region.cell_id = cell.cell_id
       LEFT JOIN relay_cell_admission admission ON admission.cell_id = cell.cell_id
       LEFT JOIN relay_cell_runtime runtime ON runtime.cell_id = cell.cell_id
       WHERE cell.cell_id <> ?
       ORDER BY cell.cell_id ASC`,
    // The relay edge placeholder serves no seat feed.
    [EDGE_CELL_ID]
  )
  return rows.map((row) => {
    const lastHeartbeatAt = optionalInteger(row, 'last_heartbeat_at')
    const heartbeatExpiresAt = !context.requireLiveCells
      ? Number.MAX_SAFE_INTEGER
      : optionalInteger(row, 'ready') === 1 && lastHeartbeatAt !== undefined
        ? lastHeartbeatAt + context.heartbeatTtlMs
        : null
    return {
      cellId: text(row, 'cell_id'),
      cellUrl: text(row, 'cell_url'),
      region: optionalRelayRegion(row, 'region') ?? RELAY_DEFAULT_REGION,
      heartbeatExpiresAt,
      requiredForComplete:
        heartbeatExpiresAt !== null &&
        heartbeatExpiresAt > now &&
        integer(row, 'capacity_requests') > 0 &&
        optionalInteger(row, 'roll_isolated_at') === undefined,
      // Reserve placement books only on general cells that are not isolated for a roll.
      general:
        optionalText(row, 'admission_state') === 'general' &&
        optionalInteger(row, 'roll_isolated_at') === undefined &&
        integer(row, 'capacity_requests') > 0,
      capacityRequests: integer(row, 'capacity_requests'),
      ...incarnationField(optionalText(row, 'cell_incarnation'))
    }
  })
}

export async function regionCatalog(
  context: AssignmentStoreContext
): Promise<RelayRegionCatalogEntry[]> {
  const rows = await context.database.query(
    `SELECT cell.cell_id, cell.cell_url, region.region
       FROM relay_cells cell
       LEFT JOIN relay_cell_regions region ON region.cell_id = cell.cell_id
       JOIN relay_cell_admission admission ON admission.cell_id = cell.cell_id
       JOIN relay_cell_runtime runtime ON runtime.cell_id = cell.cell_id
       WHERE cell.enabled = 1
         AND admission.admission_state = 'general'
         AND runtime.ready = ? AND runtime.last_heartbeat_at > ?
       ORDER BY cell.cell_id ASC`,
    [1, context.now() - context.heartbeatTtlMs]
  )
  const origins = new Map<RelayRegion, string[]>()
  for (const row of rows) {
    const region = optionalRelayRegion(row, 'region') ?? RELAY_DEFAULT_REGION
    const current = origins.get(region) ?? []
    if (current.length < 2) {
      current.push(text(row, 'cell_url'))
    }
    origins.set(region, current)
  }
  return RELAY_REGIONS.flatMap((region) => {
    const probeOrigins = origins.get(region)
    return probeOrigins?.length ? [{ region, probeOrigins }] : []
  })
}

function incarnationField(incarnation: string | undefined): { incarnation?: string } {
  return incarnation === undefined ? {} : { incarnation }
}
