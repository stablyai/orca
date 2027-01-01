import { RELAY_DEFAULT_REGION, type RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import { integer, text } from '../assignment/assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment/assignment-store-context.js'
import type { RelayDatabase } from '../database/database.js'
import { cellRegion } from '../assignment/placement/cell-liveness.js'
import {
  lockCellConnectionLimit,
  recordReportedHardCap,
  reportedHardCapWithinLimit
} from './admission/cell-connection-cap.js'
import { releaseHeartbeatConnectionReservationDebt } from './reservations/heartbeat-reservation-debt.js'
import type { RegionalRehomeSafetySnapshot } from '../observability/relay-runtime-observer.js'

export type CellHeartbeat = {
  cellId: string
  cellUrl: string
  cellIncarnation: string
  startedAt: number
  ready: boolean
  observedRequests: number
  region?: RelayRegion
  totalConnections?: number
  inFlightConnections?: number
  reservedConnectionUnits?: number
  enforcedConnectionUnits?: number
  connectionInclusionWatermark?: number
  connectionHardCap?: number
  connectionUnobservedBound?: number
}

export type CellRegionalRehomeStatus = {
  cellId: string
  cellIncarnation: string
  regionalRehomeProtocol: number
  safety: RegionalRehomeSafetySnapshot
}

// A cell with a connection limit must report counts that add up; one without must report none.
async function checkConnectionTelemetry(
  transaction: RelayDatabase,
  connectionLimit: Awaited<ReturnType<typeof lockCellConnectionLimit>>,
  input: CellHeartbeat
): Promise<void> {
  if (connectionLimit) {
    const reportedHardCap = reportedHardCapWithinLimit(connectionLimit, input)
    if (
      input.totalConnections === undefined ||
      input.inFlightConnections === undefined ||
      input.reservedConnectionUnits === undefined ||
      input.enforcedConnectionUnits === undefined ||
      input.enforcedConnectionUnits !==
        input.totalConnections + input.inFlightConnections + input.reservedConnectionUnits ||
      reportedHardCap === undefined
    ) {
      throw new Error('cell_connection_telemetry_mismatch')
    }
    await recordReportedHardCap(transaction, connectionLimit, input.cellId, reportedHardCap)
  } else if (
    input.totalConnections !== undefined ||
    input.inFlightConnections !== undefined ||
    input.reservedConnectionUnits !== undefined ||
    input.enforcedConnectionUnits !== undefined ||
    input.connectionInclusionWatermark !== undefined ||
    input.connectionHardCap !== undefined ||
    input.connectionUnobservedBound !== undefined
  ) {
    throw new Error('cell_connection_limit_not_configured')
  }
}

async function nextInclusionWatermark(
  transaction: RelayDatabase,
  input: CellHeartbeat
): Promise<number> {
  const currentSnapshot = (
    await transaction.queryLocked(
      `SELECT * FROM relay_cell_connection_snapshots WHERE cell_id = ?`,
      [input.cellId]
    )
  )[0]
  const previousWatermark =
    currentSnapshot && text(currentSnapshot, 'cell_incarnation') === input.cellIncarnation
      ? integer(currentSnapshot, 'inclusion_watermark')
      : -1
  const inclusionWatermark = input.connectionInclusionWatermark ?? previousWatermark + 1
  if (input.connectionInclusionWatermark !== undefined && inclusionWatermark <= previousWatermark) {
    throw new Error('stale_connection_snapshot')
  }
  return inclusionWatermark
}

async function writeConnectionCounts(
  transaction: RelayDatabase,
  input: CellHeartbeat,
  inclusionWatermark: number,
  now: number
): Promise<void> {
  await transaction.query(
    `INSERT INTO relay_cell_connection_runtime
       (cell_id, cell_incarnation, total_connections, in_flight_connections,
        reserved_connection_units, enforced_connection_units, last_heartbeat_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (cell_id) DO UPDATE SET
         cell_incarnation = excluded.cell_incarnation,
         total_connections = excluded.total_connections,
         in_flight_connections = excluded.in_flight_connections,
         reserved_connection_units = excluded.reserved_connection_units,
         enforced_connection_units = excluded.enforced_connection_units,
         last_heartbeat_at = excluded.last_heartbeat_at,
         updated_at = excluded.updated_at`,
    [
      input.cellId,
      input.cellIncarnation,
      input.totalConnections,
      input.inFlightConnections,
      input.reservedConnectionUnits,
      input.enforcedConnectionUnits,
      now,
      now
    ]
  )
  await transaction.query(
    `INSERT INTO relay_cell_connection_snapshots
       (cell_id, cell_incarnation, inclusion_watermark, total_connections,
        in_flight_connections, reserved_connection_units,
        enforced_connection_units, snapshot_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (cell_id) DO UPDATE SET
         cell_incarnation = excluded.cell_incarnation,
         inclusion_watermark = excluded.inclusion_watermark,
         total_connections = excluded.total_connections,
         in_flight_connections = excluded.in_flight_connections,
         reserved_connection_units = excluded.reserved_connection_units,
         enforced_connection_units = excluded.enforced_connection_units,
         snapshot_at = excluded.snapshot_at`,
    [
      input.cellId,
      input.cellIncarnation,
      inclusionWatermark,
      input.totalConnections,
      input.inFlightConnections,
      input.reservedConnectionUnits,
      input.enforcedConnectionUnits,
      now
    ]
  )
}

export async function recordCellHeartbeat(
  context: AssignmentStoreContext,
  input: CellHeartbeat
): Promise<void> {
  const now = context.now()
  let inclusionWatermark: number | undefined
  await context.database.transaction(async (transaction) => {
    const configured = (
      await transaction.queryLocked(`SELECT * FROM relay_cells WHERE cell_id = ?`, [input.cellId])
    )[0]
    if (!configured) {
      throw new Error('cell_not_found')
    }
    if (text(configured, 'cell_url') !== input.cellUrl) {
      throw new Error('cell_origin_mismatch')
    }
    if ((await cellRegion(transaction, input.cellId)) !== (input.region ?? RELAY_DEFAULT_REGION)) {
      throw new Error('cell_region_mismatch')
    }
    const current = (
      await transaction.queryLocked(`SELECT * FROM relay_cell_runtime WHERE cell_id = ?`, [
        input.cellId
      ])
    )[0]
    if (
      current &&
      ((text(current, 'cell_incarnation') === input.cellIncarnation &&
        input.startedAt !== integer(current, 'started_at')) ||
        (text(current, 'cell_incarnation') !== input.cellIncarnation &&
          input.startedAt <= integer(current, 'started_at')))
    ) {
      throw new Error('stale_cell_incarnation')
    }
    const connectionLimit = await lockCellConnectionLimit(transaction, input.cellId)
    await checkConnectionTelemetry(transaction, connectionLimit, input)
    await transaction.query(
      `INSERT INTO relay_cell_runtime
         (cell_id, cell_url, cell_incarnation, started_at, ready,
          observed_requests, last_heartbeat_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (cell_id) DO UPDATE SET
           cell_url = excluded.cell_url,
           cell_incarnation = excluded.cell_incarnation,
           started_at = excluded.started_at,
           ready = excluded.ready,
           observed_requests = excluded.observed_requests,
           last_heartbeat_at = excluded.last_heartbeat_at,
           updated_at = excluded.updated_at`,
      [
        input.cellId,
        input.cellUrl,
        input.cellIncarnation,
        input.startedAt,
        input.ready ? 1 : 0,
        input.observedRequests,
        now,
        now
      ]
    )
    // Live directors read relay_cell_runtime; keep heartbeats off the placement capacity lock.
    if (!context.requireLiveCells) {
      await transaction.query(
        `UPDATE relay_cells SET observed_requests = ?, last_heartbeat_at = ?, updated_at = ?
           WHERE cell_id = ?`,
        [input.observedRequests, now, now, input.cellId]
      )
    }
    if (connectionLimit) {
      inclusionWatermark = await nextInclusionWatermark(transaction, input)
      await writeConnectionCounts(transaction, input, inclusionWatermark, now)
    }
    await transaction.query(`DELETE FROM relay_cell_fences WHERE cell_id = ?`, [input.cellId])
    await transaction.query(`DELETE FROM relay_cell_committed_fences WHERE cell_id = ?`, [
      input.cellId
    ])
    await transaction.query(`DELETE FROM relay_cell_legacy_fence_adoptions WHERE cell_id = ?`, [
      input.cellId
    ])
  })
  if (inclusionWatermark !== undefined) {
    await releaseHeartbeatConnectionReservationDebt(
      context,
      input.cellId,
      input.cellIncarnation,
      inclusionWatermark,
      now
    )
  }
}

export async function recordCellRegionalRehomeStatus(
  context: AssignmentStoreContext,
  input: CellRegionalRehomeStatus
): Promise<void> {
  const now = context.now()
  await context.database.transaction(async (transaction) => {
    const runtime = (
      await transaction.queryLocked(
        `SELECT cell_incarnation FROM relay_cell_runtime WHERE cell_id = ?`,
        [input.cellId]
      )
    )[0]
    if (!runtime || text(runtime, 'cell_incarnation') !== input.cellIncarnation) {
      throw new Error('stale_cell_incarnation')
    }
    await transaction.query(
      `INSERT INTO relay_cell_capabilities
         (cell_id, cell_incarnation, regional_rehome_protocol, last_heartbeat_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (cell_id) DO UPDATE SET
           cell_incarnation = excluded.cell_incarnation,
           regional_rehome_protocol = excluded.regional_rehome_protocol,
           last_heartbeat_at = excluded.last_heartbeat_at`,
      [input.cellId, input.cellIncarnation, input.regionalRehomeProtocol, now]
    )
    const safety = input.safety
    await transaction.query(
      `INSERT INTO relay_cell_rehome_safety
         (cell_id, cell_incarnation, observed_at, sql_failures, reconnects,
          control_activity_recovery_failures, database_pool_waiting,
          database_pool_waiters_max, database_pool_wait_ms_max)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (cell_id) DO UPDATE SET
           cell_incarnation = excluded.cell_incarnation,
           observed_at = excluded.observed_at,
           sql_failures = excluded.sql_failures,
           reconnects = excluded.reconnects,
           control_activity_recovery_failures =
             excluded.control_activity_recovery_failures,
           database_pool_waiting = excluded.database_pool_waiting,
           database_pool_waiters_max = excluded.database_pool_waiters_max,
           database_pool_wait_ms_max = excluded.database_pool_wait_ms_max`,
      [
        input.cellId,
        input.cellIncarnation,
        safety.observedAt,
        safety.sqlFailures,
        safety.reconnects,
        safety.controlActivityRecoveryFailures,
        safety.databasePoolWaiting,
        safety.databasePoolWaitersMax,
        safety.databasePoolWaitMsMax
      ]
    )
  })
}
