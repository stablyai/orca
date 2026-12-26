import { ASSIGNMENT_LIMITS } from '@orca-cloud/relay-contract/assignment-invariants'
import {
  ACTIVITY_REQUEST_UNITS,
  activityKind,
  migrationActivityId,
  pendingControlActivityId
} from '../activity/activity-lease-rows.js'
import { removeActivityLease } from '../activity/activity-lease-writes.js'
import {
  insertControlConnectionReservation,
  releaseSupersededControlConnectionReservations
} from '../activity/control-connection-reservations.js'
import { lockCellInventory, lockControlConnectionReservations } from '../assignment-locks.js'
import { integer, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { AssignmentIdentity } from '../assignment-types.js'
import type { RegisteredEvacuationSupersessionInput } from './evacuation-supersession.js'
import {
  assertAssignmentActivityCounts,
  type RelayAssignmentMigration
} from './migration-checks.js'
import type { RelayDatabase, SqlRow } from '../../database/database.js'

export async function writeSupersedingMigration(
  transaction: RelayDatabase,
  identity: AssignmentIdentity,
  input: RegisteredEvacuationSupersessionInput,
  supersession: {
    existingIncarnation: SqlRow | undefined
    existingPin: SqlRow | undefined
    replacementRuntime: SqlRow
    sourceRequestUnits: number
    targetReservedUnits: number
    now: number
  }
): Promise<RelayAssignmentMigration> {
  const {
    existingIncarnation,
    existingPin,
    replacementRuntime,
    sourceRequestUnits,
    targetReservedUnits,
    now
  } = supersession
  const assignmentEpoch = input.assignmentEpoch + 1
  const expiresAt = now + ASSIGNMENT_LIMITS.migrationLeaseMs
  await transaction.query(
    `UPDATE relay_assignments SET cell_id = ?, assignment_epoch = ?,
           reserved_controls = reserved_controls + 1,
           migration_leases = migration_leases + 1,
           lease_expires_at = ?, last_activity_at = ?
         WHERE user_id = ? AND relay_host_id = ?`,
    [
      input.replacementTargetCellId,
      assignmentEpoch,
      expiresAt,
      now,
      identity.userId,
      identity.relayHostId
    ]
  )
  await transaction.query(
    `INSERT INTO relay_assignment_activity_leases
         (user_id, relay_host_id, activity_id, activity_kind, cell_id,
          request_units, expires_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      identity.userId,
      identity.relayHostId,
      pendingControlActivityId(assignmentEpoch),
      'control',
      input.replacementTargetCellId,
      1,
      expiresAt,
      now,
      identity.userId,
      identity.relayHostId,
      migrationActivityId(assignmentEpoch),
      'migration',
      input.replacementTargetCellId,
      sourceRequestUnits,
      expiresAt,
      now
    ]
  )
  await insertControlConnectionReservation(
    transaction,
    identity,
    input.replacementTargetCellId,
    assignmentEpoch,
    expiresAt,
    now
  )
  await releaseSupersededControlConnectionReservations(
    transaction,
    identity,
    input.currentTargetCellId,
    input.assignmentEpoch,
    now
  )
  await transaction.query(
    `UPDATE relay_assignment_migrations SET aborted_at = ?, updated_at = ?
         WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
    [now, now, identity.userId, identity.relayHostId, input.assignmentEpoch]
  )
  await transaction.query(
    `INSERT INTO relay_assignment_migrations
         (user_id, relay_host_id, source_cell_id, target_cell_id,
          previous_epoch, assignment_epoch, source_request_units,
          target_reserved_units, expires_at, target_registered_at,
          completed_at, aborted_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
    [
      identity.userId,
      identity.relayHostId,
      input.sourceCellId,
      input.replacementTargetCellId,
      input.assignmentEpoch,
      assignmentEpoch,
      sourceRequestUnits,
      targetReservedUnits,
      expiresAt,
      now,
      now
    ]
  )
  if (existingIncarnation) {
    await transaction.query(
      `INSERT INTO relay_assignment_migration_incarnations
           (user_id, relay_host_id, assignment_epoch, source_cell_incarnation,
            target_cell_incarnation)
           VALUES (?, ?, ?, ?, ?)`,
      [
        identity.userId,
        identity.relayHostId,
        assignmentEpoch,
        text(existingIncarnation, 'source_cell_incarnation'),
        text(replacementRuntime, 'cell_incarnation')
      ]
    )
  }
  if (existingPin) {
    await transaction.query(
      `INSERT INTO relay_post_drain_migration_pins
           (user_id, relay_host_id, assignment_epoch, drain_attempt_id,
            source_cell_id, source_cell_incarnation, target_cell_id,
            target_cell_incarnation, source_request_units, target_reserved_units,
            pinned_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        identity.userId,
        identity.relayHostId,
        assignmentEpoch,
        text(existingPin, 'drain_attempt_id'),
        input.sourceCellId,
        text(existingPin, 'source_cell_incarnation'),
        input.replacementTargetCellId,
        text(replacementRuntime, 'cell_incarnation'),
        sourceRequestUnits,
        targetReservedUnits,
        now
      ]
    )
  }
  return {
    ...identity,
    sourceCellId: input.sourceCellId,
    targetCellId: input.replacementTargetCellId,
    previousEpoch: input.assignmentEpoch,
    assignmentEpoch,
    expiresAt
  }
}

// The host already moved on to the replacement: drop what the stale epoch still holds.
export async function retireSupersededMigration(
  context: AssignmentStoreContext,
  transaction: RelayDatabase,
  identity: AssignmentIdentity,
  input: RegisteredEvacuationSupersessionInput,
  superseded: {
    assignment: SqlRow
    assignmentEpoch: number
    leases: SqlRow[]
    staleMigration: SqlRow
    now: number
  }
): Promise<{ assignmentEpoch: number; retired: boolean }> {
  const { assignment, assignmentEpoch, leases, staleMigration, now } = superseded
  const obsoleteActivityIds = new Set([
    pendingControlActivityId(input.assignmentEpoch),
    migrationActivityId(input.assignmentEpoch)
  ])
  const obsoleteLeases = leases.filter((lease) =>
    obsoleteActivityIds.has(text(lease, 'activity_id'))
  )
  assertAssignmentActivityCounts(
    assignment,
    leases,
    leases.filter((lease) => activityKind(lease) === 'migration').length
  )
  for (const lease of obsoleteLeases) {
    const kind = activityKind(lease)
    const expectedUnits =
      kind === 'migration'
        ? integer(staleMigration, 'source_request_units')
        : ACTIVITY_REQUEST_UNITS.control
    if (
      text(lease, 'cell_id') !== input.currentTargetCellId ||
      !['control', 'migration'].includes(kind) ||
      integer(lease, 'request_units') !== expectedUnits
    ) {
      throw new Error('migration_activity_topology_mismatch')
    }
  }
  if (obsoleteLeases.length > 0) {
    await lockControlConnectionReservations(transaction, identity)
    await lockCellInventory(transaction, 'request')
  }
  for (const lease of obsoleteLeases) {
    await removeActivityLease(context, transaction, identity, lease, now)
  }
  await releaseSupersededControlConnectionReservations(
    transaction,
    identity,
    input.currentTargetCellId,
    input.assignmentEpoch,
    now
  )
  await transaction.query(
    `UPDATE relay_assignment_migrations SET aborted_at = ?, updated_at = ?
           WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
    [now, now, identity.userId, identity.relayHostId, input.assignmentEpoch]
  )
  return { assignmentEpoch, retired: true }
}
