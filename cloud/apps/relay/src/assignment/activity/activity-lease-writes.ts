import { ASSIGNMENT_LIMITS } from '@orca-cloud/relay-contract/assignment-invariants'
import {
  ACTIVITY_COLUMN,
  ACTIVITY_REQUEST_UNITS,
  activityKind,
  type AssignmentActivityKind,
  pendingControlActivityId
} from './activity-lease-rows.js'
import { adjustCellReservation } from './cell-reservation-units.js'
import { insertControlConnectionReservation } from './control-connection-reservations.js'
import { integer, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { AssignmentIdentity } from '../assignment-types.js'
import type { RelayDatabase, SqlRow } from '../../database/database.js'

export async function touchAssignment(
  database: RelayDatabase,
  identity: AssignmentIdentity,
  leaseExpiresAt: number,
  now: number
): Promise<void> {
  await database.query(
    `UPDATE relay_assignments SET lease_expires_at =
         CASE WHEN lease_expires_at > ? THEN lease_expires_at ELSE ? END,
         last_activity_at = ?
       WHERE user_id = ? AND relay_host_id = ?`,
    [leaseExpiresAt, leaseExpiresAt, now, identity.userId, identity.relayHostId]
  )
}

export async function adjustActivityCount(
  database: RelayDatabase,
  identity: AssignmentIdentity,
  kind: AssignmentActivityKind,
  delta: 1 | -1,
  leaseExpiresAt: number,
  now: number
): Promise<void> {
  const column = ACTIVITY_COLUMN[kind]
  await database.query(
    `UPDATE relay_assignments SET ${column} =
         CASE WHEN ${column} + ? < 0 THEN 0 ELSE ${column} + ? END,
         lease_expires_at =
           CASE WHEN lease_expires_at > ? THEN lease_expires_at ELSE ? END,
         last_activity_at = ?
       WHERE user_id = ? AND relay_host_id = ?`,
    [delta, delta, leaseExpiresAt, leaseExpiresAt, now, identity.userId, identity.relayHostId]
  )
}

export async function removeActivityLease(
  context: AssignmentStoreContext,
  database: RelayDatabase,
  identity: AssignmentIdentity,
  lease: SqlRow,
  now: number
): Promise<void> {
  const kind = activityKind(lease)
  await adjustCellReservation(
    context,
    database,
    text(lease, 'cell_id'),
    -integer(lease, 'request_units')
  )
  await database.query(
    `DELETE FROM relay_assignment_activity_leases
       WHERE user_id = ? AND relay_host_id = ? AND activity_id = ?`,
    [identity.userId, identity.relayHostId, text(lease, 'activity_id')]
  )
  await adjustActivityCount(database, identity, kind, -1, now, now)
}

type SupersededControls = {
  database: RelayDatabase
  identity: AssignmentIdentity
  leases: SqlRow[]
  cellId: string
  retainedActivityId: string
  now: number
}

// Return freed units for the caller’s final conditional cell write; do not touch that contended row here.
export async function removeSupersededSameCellControls({
  database,
  identity,
  leases,
  cellId,
  retainedActivityId,
  now
}: SupersededControls): Promise<number> {
  const superseded = leases.filter(
    (lease) =>
      activityKind(lease) === 'control' &&
      text(lease, 'cell_id') === cellId &&
      text(lease, 'activity_id') !== retainedActivityId
  )
  if (superseded.length === 0) {
    return 0
  }
  if (
    superseded.some((lease) => integer(lease, 'request_units') !== ACTIVITY_REQUEST_UNITS.control)
  ) {
    throw new Error('activity_lease_shape_mismatch')
  }
  await database.query(
    `DELETE FROM relay_assignment_activity_leases
       WHERE user_id = ? AND relay_host_id = ? AND activity_kind = 'control'
         AND cell_id = ? AND activity_id <> ?`,
    [identity.userId, identity.relayHostId, cellId, retainedActivityId]
  )
  const remainingControls =
    leases.filter((lease) => activityKind(lease) === 'control').length - superseded.length
  await database.query(
    `UPDATE relay_assignments SET reserved_controls = ?, last_activity_at = ?
       WHERE user_id = ? AND relay_host_id = ?`,
    [remainingControls, now, identity.userId, identity.relayHostId]
  )
  // The shape check above proved every superseded lease holds exactly the
  // control unit, so the freed units are exact without re-summing the cell.
  return superseded.length * ACTIVITY_REQUEST_UNITS.control
}

export async function insertPendingControlLease(
  database: RelayDatabase,
  identity: AssignmentIdentity,
  cellId: string,
  assignmentEpoch: number,
  now: number
): Promise<void> {
  const timeoutAt = now + ASSIGNMENT_LIMITS.activityLeaseMs
  await database.query(
    `INSERT INTO relay_assignment_activity_leases
       (user_id, relay_host_id, activity_id, activity_kind, cell_id,
        request_units, expires_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, relay_host_id, activity_id) DO UPDATE SET
         expires_at = excluded.expires_at, updated_at = excluded.updated_at`,
    [
      identity.userId,
      identity.relayHostId,
      pendingControlActivityId(assignmentEpoch),
      'control',
      cellId,
      1,
      timeoutAt,
      now
    ]
  )
  await insertControlConnectionReservation(
    database,
    identity,
    cellId,
    assignmentEpoch,
    timeoutAt,
    now
  )
}
