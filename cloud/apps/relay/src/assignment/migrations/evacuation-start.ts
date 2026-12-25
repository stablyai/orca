import { ASSIGNMENT_LIMITS } from '@orca-cloud/relay-contract/assignment-invariants'
import { migrationActivityId, pendingControlActivityId } from '../activity/activity-lease-rows.js'
import { adjustCellReservation } from '../activity/cell-reservation-units.js'
import { insertControlConnectionReservation } from '../activity/control-connection-reservations.js'
import {
  assignmentRow,
  lockAssignmentActivities,
  lockCellInventory,
  lockControlConnectionReservations
} from '../assignment-locks.js'
import { integer, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { AssignmentIdentity } from '../assignment-types.js'
import { assignmentMigration, type RelayAssignmentMigration } from './migration-checks.js'
import { assertCellConnectionHeadroom } from '../placement/cell-connection-headroom.js'
import { cellIsLive } from '../placement/cell-liveness.js'

export type CellEvacuationCapacity = {
  sourceAssignments: number
  requiredTargetUnits: number
  availableTargetUnits: number
}

export async function startActiveCellEvacuations(
  context: AssignmentStoreContext,
  sourceCellId: string,
  targetCellId: string,
  limit: number
): Promise<number> {
  await context.reserveModes.refuseReserveCell(sourceCellId)
  await context.reserveModes.refuseReserveCell(targetCellId)
  const rows = await context.database.query(
    `SELECT user_id, relay_host_id FROM relay_assignments
       WHERE cell_id = ? AND
         (reserved_controls > 0 OR reserved_splices > 0 OR reserved_invites > 0 OR
          pending_installs > 0 OR pending_confirmations > 0 OR migration_leases > 0)
       ORDER BY user_id, relay_host_id LIMIT ?`,
    [sourceCellId, limit]
  )
  let started = 0
  for (const row of rows) {
    const migration = await startEvacuation(
      context,
      { userId: text(row, 'user_id'), relayHostId: text(row, 'relay_host_id') },
      targetCellId,
      sourceCellId
    )
    if (migration) started++
  }
  return started
}

export async function cellEvacuationCapacity(
  context: AssignmentStoreContext,
  sourceCellId: string,
  targetCellId: string
): Promise<CellEvacuationCapacity> {
  await context.reserveModes.refuseReserveCell(sourceCellId)
  await context.reserveModes.refuseReserveCell(targetCellId)
  const cells = await context.database.query(
    `SELECT * FROM relay_cells WHERE cell_id IN (?, ?) ORDER BY cell_id`,
    [sourceCellId, targetCellId]
  )
  if (!cells.some((row) => text(row, 'cell_id') === sourceCellId)) {
    throw new Error('source_cell_not_found')
  }
  const target = cells.find((row) => text(row, 'cell_id') === targetCellId)
  if (!target) throw new Error('target_cell_not_found')
  if (!(await cellIsLive(context, context.database, targetCellId, context.now()))) {
    throw new Error('target_cell_unavailable')
  }
  const summary = (
    await context.database.query(
      `SELECT COUNT(*) AS assignments,
           COALESCE(SUM((SELECT COALESCE(SUM(lease.request_units), 0)
             FROM relay_assignment_activity_leases lease
             WHERE lease.user_id = assignment.user_id
               AND lease.relay_host_id = assignment.relay_host_id)), 0) AS source_units
         FROM relay_assignments assignment
         WHERE assignment.cell_id = ? AND
           (assignment.reserved_controls > 0 OR assignment.reserved_splices > 0 OR
            assignment.reserved_invites > 0 OR assignment.pending_installs > 0 OR
            assignment.pending_confirmations > 0 OR assignment.migration_leases > 0)`,
      [sourceCellId]
    )
  )[0]!
  const sourceAssignments = integer(summary, 'assignments')
  return {
    sourceAssignments,
    // Each migration reserves its future target control plus all source-owned units.
    requiredTargetUnits: integer(summary, 'source_units') + sourceAssignments,
    availableTargetUnits:
      integer(target, 'capacity_requests') - integer(target, 'reserved_requests')
  }
}

export async function startEvacuation(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity,
  targetCellId: string
): Promise<RelayAssignmentMigration>
export async function startEvacuation(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity,
  targetCellId: string,
  expectedSourceCellId: string
): Promise<RelayAssignmentMigration | null>
export async function startEvacuation(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity,
  targetCellId: string,
  expectedSourceCellId?: string
): Promise<RelayAssignmentMigration | null> {
  const now = context.now()
  await context.reserveModes.reserveModeCells()
  return await context.database.transaction(async (transaction) => {
    const assignment = await assignmentRow(transaction, identity)
    if (!assignment) throw new Error('assignment_not_found')
    const sourceCellId = text(assignment, 'cell_id')
    // Bulk selection is intentionally staleable; fence it before considering
    // an existing migration that already moved the assignment to its target.
    if (expectedSourceCellId && sourceCellId !== expectedSourceCellId) return null
    const existing = (
      await transaction.queryLocked(
        `SELECT * FROM relay_assignment_migrations
           WHERE user_id = ? AND relay_host_id = ? AND completed_at IS NULL
             AND aborted_at IS NULL AND expires_at > ?
           ORDER BY assignment_epoch DESC LIMIT 1`,
        [identity.userId, identity.relayHostId, now]
      )
    )[0]
    if (existing) {
      if (text(existing, 'target_cell_id') !== targetCellId) {
        throw new Error('migration_in_progress')
      }
      return assignmentMigration(identity, existing)
    }
    if (sourceCellId === targetCellId) throw new Error('target_matches_source')
    await context.reserveModes.refuseReserveCell(sourceCellId, transaction)
    await context.reserveModes.refuseReserveCell(targetCellId, transaction)
    await lockAssignmentActivities(transaction, identity)
    await lockControlConnectionReservations(transaction, identity)
    const cells = await lockCellInventory(transaction, 'request')
    const target = cells.find((row) => text(row, 'cell_id') === targetCellId)
    if (!target || integer(target, 'enabled') !== 1) throw new Error('target_cell_unavailable')
    if (!(await cellIsLive(context, transaction, targetCellId, now))) {
      throw new Error('target_cell_unavailable')
    }
    let sourceCellIncarnation: string | undefined
    let targetCellIncarnation: string | undefined
    if (context.requireLiveCells) {
      const runtimes = await transaction.queryLocked(
        `SELECT * FROM relay_cell_runtime WHERE cell_id IN (?, ?) ORDER BY cell_id`,
        [sourceCellId, targetCellId]
      )
      const sourceRuntime = runtimes.find((runtime) => text(runtime, 'cell_id') === sourceCellId)
      const targetRuntime = runtimes.find((runtime) => text(runtime, 'cell_id') === targetCellId)
      if (
        !sourceRuntime ||
        integer(sourceRuntime, 'ready') !== 1 ||
        integer(sourceRuntime, 'last_heartbeat_at') <= now - context.heartbeatTtlMs
      ) {
        throw new Error('source_cell_unavailable')
      }
      if (
        !targetRuntime ||
        integer(targetRuntime, 'ready') !== 1 ||
        integer(targetRuntime, 'last_heartbeat_at') <= now - context.heartbeatTtlMs
      ) {
        throw new Error('target_cell_unavailable')
      }
      sourceCellIncarnation = text(sourceRuntime, 'cell_incarnation')
      targetCellIncarnation = text(targetRuntime, 'cell_incarnation')
    }
    await assertCellConnectionHeadroom(context, transaction, targetCellId)
    const sourceUnitsRow = (
      await transaction.query(
        `SELECT COALESCE(SUM(request_units), 0) AS units
           FROM relay_assignment_activity_leases
           WHERE user_id = ? AND relay_host_id = ? AND cell_id = ?`,
        [identity.userId, identity.relayHostId, sourceCellId]
      )
    )[0]
    const sourceRequestUnits = integer(sourceUnitsRow!, 'units')
    const targetReservedUnits = sourceRequestUnits + 1
    await adjustCellReservation(context, transaction, targetCellId, targetReservedUnits)
    const previousEpoch = integer(assignment, 'assignment_epoch')
    const assignmentEpoch = previousEpoch + 1
    const expiresAt = now + ASSIGNMENT_LIMITS.migrationLeaseMs
    await transaction.query(
      `UPDATE relay_assignments SET cell_id = ?, assignment_epoch = ?,
           reserved_controls = reserved_controls + 1,
           migration_leases = migration_leases + 1,
           lease_expires_at = ?, last_activity_at = ?
         WHERE user_id = ? AND relay_host_id = ?`,
      [targetCellId, assignmentEpoch, expiresAt, now, identity.userId, identity.relayHostId]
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
        targetCellId,
        1,
        expiresAt,
        now,
        identity.userId,
        identity.relayHostId,
        migrationActivityId(assignmentEpoch),
        'migration',
        targetCellId,
        sourceRequestUnits,
        expiresAt,
        now
      ]
    )
    await insertControlConnectionReservation(
      transaction,
      identity,
      targetCellId,
      assignmentEpoch,
      expiresAt,
      now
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
        sourceCellId,
        targetCellId,
        previousEpoch,
        assignmentEpoch,
        sourceRequestUnits,
        targetReservedUnits,
        expiresAt,
        now,
        now
      ]
    )
    if (sourceCellIncarnation && targetCellIncarnation) {
      await transaction.query(
        `INSERT INTO relay_assignment_migration_incarnations
           (user_id, relay_host_id, assignment_epoch, source_cell_incarnation,
            target_cell_incarnation)
           VALUES (?, ?, ?, ?, ?)`,
        [
          identity.userId,
          identity.relayHostId,
          assignmentEpoch,
          sourceCellIncarnation,
          targetCellIncarnation
        ]
      )
    }
    return {
      ...identity,
      sourceCellId,
      targetCellId,
      previousEpoch,
      assignmentEpoch,
      expiresAt
    }
  })
}

export async function markMigrationTargetRegistered(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity,
  input: { cellId: string; assignmentEpoch: number }
): Promise<boolean> {
  const now = context.now()
  return await context.database.transaction(async (transaction) => {
    const rows = await transaction.queryLocked(
      `SELECT * FROM relay_assignment_migrations
         WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?
           AND target_cell_id = ? AND completed_at IS NULL AND aborted_at IS NULL`,
      [identity.userId, identity.relayHostId, input.assignmentEpoch, input.cellId]
    )
    if (!rows[0]) return false
    await transaction.query(
      `UPDATE relay_assignment_migrations
         SET target_registered_at = COALESCE(target_registered_at, ?), updated_at = ?
         WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
      [now, now, identity.userId, identity.relayHostId, input.assignmentEpoch]
    )
    return true
  })
}
