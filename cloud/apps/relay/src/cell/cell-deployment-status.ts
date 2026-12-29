import type { RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import { integer, optionalInteger, optionalText, text } from '../assignment/assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment/assignment-store-context.js'
import { cellRegion } from '../assignment/placement/cell-liveness.js'
import {
  type CellAdmissionState,
  parseCellAdmissionState
} from './admission/cell-admission-selector.js'
import {
  type CellConnectionCap,
  CONNECTION_CAP_COLUMNS_SQL,
  readCellConnectionCap
} from './admission/cell-connection-cap.js'
import { RelayCellInReserveModeError } from './reservations/cell-reserve-modes.js'

// Rows the cell heartbeats itself: true in either admit mode.
type CellDeploymentBaseStatus = {
  cellId: string
  cellUrl: string
  region: RelayRegion
  enabled: boolean
  admissionState: CellAdmissionState
  capacityRequests: number
  connectionCapacity:
    | null
    | (CellConnectionCap & {
        observedConnections: number
        inFlightConnections: number
        reservedConnectionUnits: number
        enforcedConnectionUnits: number
        pendingControlReservations: number
        heartbeatFresh: boolean
      })
  runtime: null | {
    cellUrl: string
    cellIncarnation: string
    startedAt: number
    ready: boolean
    observedRequests: number
    lastHeartbeatAt: number
    heartbeatFresh: boolean
    regionalRehomeProtocol: number
  }
}

// Per-host rows: a reserve-mode cell's are a lagging mirror, so they are never reported for one.
type CellPerHostCounts = {
  reservedRequests: number
  assignments: number
  activityLeases: number
  activityRequestUnits: number
  restartBlockingActivityLeases: number
  restartBlockingActivityRequestUnits: number
  restartBlockingReservedRequests: number
  outgoingMigrations: number
  incomingMigrations: number
}

export type CellDeploymentStatus = CellDeploymentBaseStatus & CellPerHostCounts

export type ReserveAwareCellDeploymentStatus =
  | { admitMode: 'db'; status: CellDeploymentStatus }
  | { admitMode: 'reserve'; status: CellDeploymentBaseStatus }

// Its host counts here are stale for a reserve-mode cell, so tooling must not read it as empty.
export async function cellDeploymentStatus(
  context: AssignmentStoreContext,
  cellId: string
): Promise<CellDeploymentStatus> {
  await context.reserveModes.refuseReserveCell(cellId)
  const base = await cellDeploymentBaseStatus(context, cellId)
  return { ...base, ...(await cellPerHostCounts(context, cellId)) }
}

// For tooling that knows a reserve-mode cell: it gets no per-host counts, rather than stale ones.
export async function reserveAwareCellDeploymentStatus(
  context: AssignmentStoreContext,
  cellId: string
): Promise<ReserveAwareCellDeploymentStatus> {
  const reserveCells = await context.reserveModes.reserveModeCells()
  if (reserveCells === null) {
    throw new RelayCellInReserveModeError(null)
  }
  const base = await cellDeploymentBaseStatus(context, cellId)
  if (reserveCells.has(cellId)) {
    return { admitMode: 'reserve', status: base }
  }
  return { admitMode: 'db', status: { ...base, ...(await cellPerHostCounts(context, cellId)) } }
}

async function cellDeploymentBaseStatus(
  context: AssignmentStoreContext,
  cellId: string
): Promise<CellDeploymentBaseStatus> {
  const cellRow = (
    await context.database.query(
      `SELECT cell.*, runtime.cell_url AS runtime_cell_url,
           admission.admission_state,
           runtime.cell_incarnation AS runtime_cell_incarnation,
           runtime.started_at AS runtime_started_at, runtime.ready AS runtime_ready,
           runtime.observed_requests AS runtime_observed_requests,
           runtime.last_heartbeat_at AS runtime_last_heartbeat_at,
           COALESCE(capabilities.regional_rehome_protocol, 0)
             AS runtime_regional_rehome_protocol
         FROM relay_cells cell
         LEFT JOIN relay_cell_admission admission ON admission.cell_id = cell.cell_id
         LEFT JOIN relay_cell_runtime runtime ON runtime.cell_id = cell.cell_id
         LEFT JOIN relay_cell_capabilities capabilities
           ON capabilities.cell_id = runtime.cell_id
          AND capabilities.cell_incarnation = runtime.cell_incarnation
         WHERE cell.cell_id = ?`,
      [cellId]
    )
  )[0]
  if (!cellRow) {
    throw new Error('cell_not_found')
  }
  const connectionRow = (
    await context.database.query(
      `SELECT ${CONNECTION_CAP_COLUMNS_SQL},
           connection_runtime.total_connections, connection_runtime.in_flight_connections,
           connection_runtime.reserved_connection_units,
           connection_runtime.enforced_connection_units,
           connection_runtime.last_heartbeat_at,
           current_runtime.cell_incarnation AS current_incarnation,
           connection_runtime.cell_incarnation AS connection_incarnation,
           (SELECT COUNT(*) FROM relay_control_connection_reservations reservation
            WHERE reservation.cell_id = limits.cell_id
              AND reservation.state IN
                ('reserved', 'late-arrival-debt', 'claimed')) AS outstanding_reservations
         FROM relay_cell_connection_limits limits
         LEFT JOIN relay_cell_connection_runtime connection_runtime
           ON connection_runtime.cell_id = limits.cell_id
         LEFT JOIN relay_cell_runtime current_runtime
           ON current_runtime.cell_id = limits.cell_id
         WHERE limits.cell_id = ?`,
      [cellId]
    )
  )[0]
  const runtimeHeartbeat = optionalInteger(cellRow, 'runtime_last_heartbeat_at')
  const connectionHeartbeat = connectionRow
    ? optionalInteger(connectionRow, 'last_heartbeat_at')
    : undefined
  return {
    cellId,
    cellUrl: text(cellRow, 'cell_url'),
    region: await cellRegion(context.database, cellId),
    enabled: integer(cellRow, 'enabled') === 1,
    admissionState: parseCellAdmissionState(text(cellRow, 'admission_state')),
    capacityRequests: integer(cellRow, 'capacity_requests'),
    connectionCapacity: connectionRow
      ? {
          ...readCellConnectionCap(connectionRow),
          observedConnections: optionalInteger(connectionRow, 'total_connections') ?? 0,
          inFlightConnections: optionalInteger(connectionRow, 'in_flight_connections') ?? 0,
          reservedConnectionUnits: optionalInteger(connectionRow, 'reserved_connection_units') ?? 0,
          enforcedConnectionUnits: optionalInteger(connectionRow, 'enforced_connection_units') ?? 0,
          pendingControlReservations: integer(connectionRow, 'outstanding_reservations'),
          heartbeatFresh:
            connectionHeartbeat !== undefined &&
            connectionHeartbeat > context.now() - context.heartbeatTtlMs &&
            optionalText(connectionRow, 'current_incarnation') ===
              optionalText(connectionRow, 'connection_incarnation')
        }
      : null,
    runtime:
      runtimeHeartbeat === undefined
        ? null
        : {
            cellUrl: text(cellRow, 'runtime_cell_url'),
            cellIncarnation: text(cellRow, 'runtime_cell_incarnation'),
            startedAt: integer(cellRow, 'runtime_started_at'),
            ready: integer(cellRow, 'runtime_ready') === 1,
            observedRequests: integer(cellRow, 'runtime_observed_requests'),
            lastHeartbeatAt: runtimeHeartbeat,
            heartbeatFresh: runtimeHeartbeat > context.now() - context.heartbeatTtlMs,
            regionalRehomeProtocol: integer(cellRow, 'runtime_regional_rehome_protocol')
          }
  }
}

async function cellPerHostCounts(
  context: AssignmentStoreContext,
  cellId: string
): Promise<CellPerHostCounts> {
  const activityRow = (
    await context.database.query(
      `WITH activity AS (
           SELECT COUNT(*) AS activity_lease_count,
             COALESCE(SUM(request_units), 0) AS activity_request_units,
             COALESCE(SUM(CASE WHEN activity_kind = 'control'
                                    AND activity_id LIKE 'control-pending:%'
                                    AND request_units = 1
                               THEN 1 ELSE 0 END), 0) AS pending_control_units
           FROM relay_assignment_activity_leases WHERE cell_id = ?
         )
         SELECT cell.reserved_requests,
           activity.activity_lease_count, activity.activity_request_units,
           activity.activity_lease_count - activity.pending_control_units
             AS restart_blocking_activity_leases,
           activity.activity_request_units - activity.pending_control_units
             AS restart_blocking_activity_request_units,
           cell.reserved_requests - activity.pending_control_units
             AS restart_blocking_reserved_requests
         FROM relay_cells cell
         CROSS JOIN activity
         WHERE cell.cell_id = ?`,
      [cellId, cellId]
    )
  )[0]
  if (!activityRow) {
    throw new Error('cell_not_found')
  }
  const assignmentRow = (
    await context.database.query(
      `SELECT COUNT(*) AS assignment_count FROM relay_assignments WHERE cell_id = ?`,
      [cellId]
    )
  )[0]!
  const migrationRow = (
    await context.database.query(
      `SELECT
           COALESCE(SUM(CASE WHEN source_cell_id = ? THEN 1 ELSE 0 END), 0)
             AS outgoing_migrations,
           COALESCE(SUM(CASE WHEN target_cell_id = ? THEN 1 ELSE 0 END), 0)
             AS incoming_migrations
         FROM relay_assignment_migrations
         WHERE completed_at IS NULL AND aborted_at IS NULL
           AND (source_cell_id = ? OR target_cell_id = ?)`,
      [cellId, cellId, cellId, cellId]
    )
  )[0]!
  return {
    reservedRequests: integer(activityRow, 'reserved_requests'),
    assignments: integer(assignmentRow, 'assignment_count'),
    activityLeases: integer(activityRow, 'activity_lease_count'),
    activityRequestUnits: integer(activityRow, 'activity_request_units'),
    restartBlockingActivityLeases: integer(activityRow, 'restart_blocking_activity_leases'),
    restartBlockingActivityRequestUnits: integer(
      activityRow,
      'restart_blocking_activity_request_units'
    ),
    restartBlockingReservedRequests: integer(activityRow, 'restart_blocking_reserved_requests'),
    outgoingMigrations: integer(migrationRow, 'outgoing_migrations'),
    incomingMigrations: integer(migrationRow, 'incoming_migrations')
  }
}
