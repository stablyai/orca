import {
  activityLeaseById,
  activityUnitsForCell,
  migrationActivityId
} from '../activity/activity-lease-rows.js'
import { removeActivityLease } from '../activity/activity-lease-writes.js'
import { releaseSupersededControlConnectionReservations } from '../activity/control-connection-reservations.js'
import { reconcileReservationAccounting } from '../activity/reservation-accounting.js'
import {
  assignmentRow,
  isDatabaseLockTimeout,
  isDatabaseLockUnavailable,
  lockAssignmentActivities,
  lockCellInventory,
  lockControlConnectionReservations,
  withAssignmentLockRetry
} from '../assignment-locks.js'
import { integer, optionalInteger, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { AssignmentIdentity } from '../assignment-types.js'
import {
  assertAssignmentActivityAccounting,
  assertCellReservationAccounting,
  assertCurrentMigrationAssignment,
  assertMigrationPair,
  isIncompleteMigration,
  isMissingMigration
} from './migration-checks.js'
import { cellIsLive } from '../placement/cell-liveness.js'
import { requireCellFence } from '../../cell/fences/cell-fences.js'
import type { SqlRow } from '../../database/database.js'

export type DeadSourceCompletionResult = {
  changed: boolean
  assignmentEpoch: number
  sourceCellId: string
  targetCellId: string
}

export async function completeReadyEvacuations(
  context: AssignmentStoreContext,
  limit = 100
): Promise<number> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new Error('invalid_evacuation_completion_limit')
  }
  const now = context.now()
  const runtimeSafety = context.requireLiveCells
    ? `AND EXISTS (
           SELECT 1 FROM relay_cells source_cell
           WHERE source_cell.cell_id = migration.source_cell_id
             AND source_cell.enabled = 0
         )
         AND EXISTS (
           SELECT 1 FROM relay_cells target_cell
           WHERE target_cell.cell_id = migration.target_cell_id
             AND target_cell.enabled = 1
         )
         AND EXISTS (
           SELECT 1 FROM relay_cell_runtime source_runtime
           WHERE source_runtime.cell_id = migration.source_cell_id
             AND source_runtime.ready = 1
             AND source_runtime.observed_requests = 0
             AND source_runtime.last_heartbeat_at > ?
         )
         AND EXISTS (
           SELECT 1 FROM relay_cell_runtime target_runtime
           WHERE target_runtime.cell_id = migration.target_cell_id
             AND target_runtime.ready = 1
             AND target_runtime.last_heartbeat_at > ?
         )`
    : ''
  const targetIncarnation = context.requireLiveCells
    ? `AND target_control.updated_at >= (
           SELECT target_runtime.started_at FROM relay_cell_runtime target_runtime
           WHERE target_runtime.cell_id = migration.target_cell_id
         )`
    : ''
  // Selection avoids polling offline desktops; completeEvacuation rechecks
  // current target activity and zero source ownership under row locks.
  const candidates = await context.database.query(
    `SELECT migration.user_id, migration.relay_host_id, migration.source_cell_id,
         migration.target_cell_id, migration.assignment_epoch
       FROM relay_assignment_migrations migration
       WHERE migration.target_registered_at IS NOT NULL
         AND migration.completed_at IS NULL AND migration.aborted_at IS NULL
         ${runtimeSafety}
         AND NOT EXISTS (
           SELECT 1 FROM relay_assignment_activity_leases source_lease
           WHERE source_lease.user_id = migration.user_id
             AND source_lease.relay_host_id = migration.relay_host_id
             AND source_lease.cell_id = migration.source_cell_id
         )
         AND EXISTS (
           SELECT 1 FROM relay_assignment_activity_leases target_control
           WHERE target_control.user_id = migration.user_id
             AND target_control.relay_host_id = migration.relay_host_id
             AND target_control.cell_id = migration.target_cell_id
             AND target_control.activity_kind = 'control'
             AND target_control.activity_id NOT LIKE 'control-pending:%'
             AND target_control.expires_at > ?
             ${targetIncarnation}
         )
       ORDER BY migration.user_id, migration.relay_host_id
       LIMIT ?`,
    [
      ...(context.requireLiveCells
        ? [now - context.heartbeatTtlMs, now - context.heartbeatTtlMs]
        : []),
      now,
      limit
    ]
  )
  const pairs = new Map<string, { sourceCellId: string; targetCellId: string }>()
  let completed = 0
  for (const row of candidates) {
    const sourceCellId = text(row, 'source_cell_id')
    const targetCellId = text(row, 'target_cell_id')
    pairs.set(JSON.stringify([sourceCellId, targetCellId]), { sourceCellId, targetCellId })
    try {
      await completeEvacuation(
        context,
        { userId: text(row, 'user_id'), relayHostId: text(row, 'relay_host_id') },
        integer(row, 'assignment_epoch')
      )
      completed++
    } catch (error) {
      if (!isIncompleteMigration(error) && !isMissingMigration(error)) throw error
    }
  }
  for (const { sourceCellId, targetCellId } of pairs.values()) {
    if ((await activeCellMigrations(context, sourceCellId, targetCellId)).length === 0) {
      await reconcileReservationAccounting(context, sourceCellId, targetCellId)
    }
  }
  return completed
}

export async function completeEvacuation(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity,
  assignmentEpoch: number
): Promise<void> {
  const now = context.now()
  await context.reserveModes.reserveModeCells()
  await context.database.transaction(async (transaction) => {
    const assignment = await assignmentRow(transaction, identity)
    const row = (
      await transaction.queryLocked(
        `SELECT * FROM relay_assignment_migrations
           WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?
             AND completed_at IS NULL AND aborted_at IS NULL`,
        [identity.userId, identity.relayHostId, assignmentEpoch]
      )
    )[0]
    if (!row) throw new Error('migration_not_found')
    if (optionalInteger(row, 'target_registered_at') === undefined) {
      throw new Error('migration_target_not_registered')
    }
    const sourceCellId = text(row, 'source_cell_id')
    const targetCellId = text(row, 'target_cell_id')
    if (
      !assignment ||
      text(assignment, 'cell_id') !== targetCellId ||
      integer(assignment, 'assignment_epoch') !== assignmentEpoch
    ) {
      throw new Error('migration_assignment_mismatch')
    }
    const activityLeases = await lockAssignmentActivities(transaction, identity)
    const sourceUnits = activityUnitsForCell(activityLeases, sourceCellId)
    if (sourceUnits > 0) throw new Error('migration_source_still_active')
    // A reserve source keeps no activity rows, so "no source units" proves nothing there.
    await context.reserveModes.refuseReserveCell(sourceCellId, transaction)
    let cellsLocked = false
    let targetStartedAt = 0
    if (context.requireLiveCells) {
      let cells: SqlRow[]
      try {
        cells = await lockCellInventory(transaction, 'nowait')
      } catch (error) {
        if (isDatabaseLockUnavailable(error)) {
          // Mixed-version workers may still hold a cell-first lock; defer
          // instead of waiting long enough to form their legacy lock cycle.
          throw new Error('migration_cell_inventory_busy')
        }
        throw error
      }
      cellsLocked = true
      const source = cells.find((cell) => text(cell, 'cell_id') === sourceCellId)
      const target = cells.find((cell) => text(cell, 'cell_id') === targetCellId)
      if (!source || integer(source, 'enabled') !== 0) {
        throw new Error('migration_source_admission_changed')
      }
      if (!target || integer(target, 'enabled') !== 1) {
        throw new Error('migration_target_admission_changed')
      }
      const runtimes = await transaction.queryLocked(
        `SELECT * FROM relay_cell_runtime WHERE cell_id IN (?, ?) ORDER BY cell_id`,
        [sourceCellId, targetCellId]
      )
      const sourceRuntime = runtimes.find((runtime) => text(runtime, 'cell_id') === sourceCellId)
      const targetRuntime = runtimes.find((runtime) => text(runtime, 'cell_id') === targetCellId)
      const freshAfter = now - context.heartbeatTtlMs
      if (
        !sourceRuntime ||
        integer(sourceRuntime, 'ready') !== 1 ||
        integer(sourceRuntime, 'observed_requests') !== 0 ||
        integer(sourceRuntime, 'last_heartbeat_at') <= freshAfter
      ) {
        throw new Error('migration_source_runtime_not_quiescent')
      }
      if (
        !targetRuntime ||
        integer(targetRuntime, 'ready') !== 1 ||
        integer(targetRuntime, 'last_heartbeat_at') <= freshAfter
      ) {
        throw new Error('migration_target_runtime_not_ready')
      }
      targetStartedAt = integer(targetRuntime, 'started_at')
    }
    const targetIsActive = activityLeases.some(
      (lease) =>
        text(lease, 'cell_id') === targetCellId &&
        text(lease, 'activity_kind') === 'control' &&
        !text(lease, 'activity_id').startsWith('control-pending:') &&
        integer(lease, 'expires_at') > now &&
        integer(lease, 'updated_at') >= targetStartedAt
    )
    if (!targetIsActive) throw new Error('migration_target_not_active')
    const lease = activityLeaseById(activityLeases, migrationActivityId(assignmentEpoch))
    if (lease && !cellsLocked) await lockCellInventory(transaction, 'pool-default')
    if (lease) await removeActivityLease(context, transaction, identity, lease, now)
    await transaction.query(
      `UPDATE relay_assignment_migrations SET completed_at = ?, updated_at = ?
         WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
      [now, now, identity.userId, identity.relayHostId, assignmentEpoch]
    )
  })
}

export async function completeEvacuationFromDeadSource(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity,
  input: {
    assignmentEpoch: number
    sourceCellId: string
    targetCellId: string
  }
): Promise<DeadSourceCompletionResult> {
  try {
    return await withAssignmentLockRetry(
      async (inventoryFirst) =>
        await completeEvacuationFromDeadSourceOnce(context, identity, input, inventoryFirst)
    )
  } catch (error) {
    if (isDatabaseLockUnavailable(error)) {
      throw new Error('migration_cell_inventory_busy')
    }
    throw error
  }
}

async function completeEvacuationFromDeadSourceOnce(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity,
  input: {
    assignmentEpoch: number
    sourceCellId: string
    targetCellId: string
  },
  inventoryFirst: boolean
): Promise<DeadSourceCompletionResult> {
  // A heartbeating reserve source keeps no activity rows, so its hosts are not provably off
  // it. A dead one holds no duplicate.
  const now = context.now()
  if (await cellIsLive(context, context.database, input.sourceCellId, now)) {
    await context.reserveModes.refuseReserveCell(input.sourceCellId)
  }
  return await context.database.transaction(async (transaction) => {
    await lockControlConnectionReservations(transaction, identity)
    let lockedCells: SqlRow[] | undefined
    if (inventoryFirst) {
      try {
        lockedCells = await lockCellInventory(transaction, 'request')
      } catch (error) {
        if (isDatabaseLockTimeout(error)) {
          throw new Error('database_lock_unavailable')
        }
        throw error
      }
    }
    const assignment = await assignmentRow(transaction, identity, inventoryFirst)
    const row = (
      await transaction.queryLocked(
        `SELECT * FROM relay_assignment_migrations
           WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
        [identity.userId, identity.relayHostId, input.assignmentEpoch]
      )
    )[0]
    if (!row) throw new Error('migration_not_found')
    assertMigrationPair(row, input.sourceCellId, input.targetCellId)
    if (optionalInteger(row, 'completed_at') !== undefined) {
      return deadSourceCompletionResult(row, false)
    }
    if (optionalInteger(row, 'aborted_at') !== undefined) {
      throw new Error('migration_already_aborted')
    }
    if (optionalInteger(row, 'target_registered_at') === undefined) {
      throw new Error('migration_target_not_registered')
    }
    assertCurrentMigrationAssignment(assignment, row)
    const activityLeases = await lockAssignmentActivities(transaction, identity)
    assertAssignmentActivityAccounting(assignment, activityLeases, row)
    if (
      activityLeases.some(
        (lease) => ![input.sourceCellId, input.targetCellId].includes(text(lease, 'cell_id'))
      )
    ) {
      throw new Error('migration_activity_topology_mismatch')
    }
    if (activityUnitsForCell(activityLeases, input.sourceCellId) > 0) {
      throw new Error('migration_source_still_active')
    }
    const cells = lockedCells ?? (await lockCellInventory(transaction, 'nowait'))
    const source = cells.find((cell) => text(cell, 'cell_id') === input.sourceCellId)
    const target = cells.find((cell) => text(cell, 'cell_id') === input.targetCellId)
    if (!source || integer(source, 'enabled') !== 0) {
      throw new Error('migration_source_admission_changed')
    }
    if (!target || integer(target, 'enabled') !== 1) {
      throw new Error('migration_target_admission_changed')
    }
    await assertCellReservationAccounting(transaction, cells, [
      input.sourceCellId,
      input.targetCellId
    ])
    const runtimes = await transaction.queryLocked(
      `SELECT * FROM relay_cell_runtime WHERE cell_id IN (?, ?) ORDER BY cell_id`,
      [input.sourceCellId, input.targetCellId]
    )
    const sourceRuntime = runtimes.find(
      (runtime) => text(runtime, 'cell_id') === input.sourceCellId
    )
    const targetRuntime = runtimes.find(
      (runtime) => text(runtime, 'cell_id') === input.targetCellId
    )
    const freshAfter = now - context.heartbeatTtlMs
    await requireCellFence(transaction, input.sourceCellId, sourceRuntime, now)
    if (!sourceRuntime || integer(sourceRuntime, 'last_heartbeat_at') > freshAfter) {
      throw new Error('migration_source_runtime_not_dead')
    }
    if (
      !targetRuntime ||
      integer(targetRuntime, 'ready') !== 1 ||
      integer(targetRuntime, 'last_heartbeat_at') <= freshAfter
    ) {
      throw new Error('migration_target_runtime_not_ready')
    }
    const targetIsActive = activityLeases.some(
      (lease) =>
        text(lease, 'cell_id') === input.targetCellId &&
        text(lease, 'activity_kind') === 'control' &&
        !text(lease, 'activity_id').startsWith('control-pending:') &&
        integer(lease, 'expires_at') > now &&
        integer(lease, 'updated_at') >= integer(targetRuntime, 'started_at')
    )
    if (!targetIsActive) {
      const inactiveTargetControls = activityLeases.filter(
        (lease) =>
          text(lease, 'cell_id') === input.targetCellId &&
          text(lease, 'activity_kind') === 'control'
      )
      for (const lease of inactiveTargetControls) {
        await removeActivityLease(context, transaction, identity, lease, now)
      }
      await releaseSupersededControlConnectionReservations(
        transaction,
        identity,
        input.targetCellId,
        input.assignmentEpoch,
        now
      )
    }
    const migrationLease = activityLeaseById(
      activityLeases,
      migrationActivityId(input.assignmentEpoch)
    )
    if (migrationLease) {
      await removeActivityLease(context, transaction, identity, migrationLease, now)
    }
    await transaction.query(
      `UPDATE relay_assignment_migrations SET completed_at = ?, updated_at = ?
         WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
      [now, now, identity.userId, identity.relayHostId, input.assignmentEpoch]
    )
    return deadSourceCompletionResult(row, true)
  })
}

function deadSourceCompletionResult(row: SqlRow, changed: boolean): DeadSourceCompletionResult {
  return {
    changed,
    assignmentEpoch: integer(row, 'assignment_epoch'),
    sourceCellId: text(row, 'source_cell_id'),
    targetCellId: text(row, 'target_cell_id')
  }
}

export async function activeCellMigrations(
  context: AssignmentStoreContext,
  sourceCellId: string,
  targetCellId: string
): Promise<SqlRow[]> {
  const targetRuntimeSafety = context.requireLiveCells
    ? `AND EXISTS (
           SELECT 1 FROM relay_cell_runtime target_runtime
           WHERE target_runtime.cell_id = migration.target_cell_id
             AND lease.updated_at >= target_runtime.started_at
         )`
    : ''
  return await context.database.query(
    `SELECT migration.*, assignment.cell_id AS current_cell_id,
         assignment.assignment_epoch AS current_assignment_epoch,
         COALESCE((
           SELECT SUM(source_lease.request_units)
           FROM relay_assignment_activity_leases source_lease
           WHERE source_lease.user_id = migration.user_id
             AND source_lease.relay_host_id = migration.relay_host_id
             AND source_lease.cell_id = migration.source_cell_id
         ), 0) AS source_activity_units,
         CASE WHEN EXISTS (
           SELECT 1 FROM relay_assignment_activity_leases lease
           WHERE lease.user_id = migration.user_id
             AND lease.relay_host_id = migration.relay_host_id
             AND lease.cell_id = migration.target_cell_id
             AND lease.activity_kind = 'control'
             AND lease.activity_id NOT LIKE 'control-pending:%'
         ) THEN 1 ELSE 0 END AS target_control_active,
         CASE WHEN EXISTS (
           SELECT 1 FROM relay_assignment_activity_leases lease
           WHERE lease.user_id = migration.user_id
             AND lease.relay_host_id = migration.relay_host_id
             AND lease.cell_id = migration.target_cell_id
             AND lease.activity_kind = 'control'
             AND lease.activity_id NOT LIKE 'control-pending:%'
             AND lease.expires_at > ?
             ${targetRuntimeSafety}
         ) THEN 1 ELSE 0 END AS target_control_current
       FROM relay_assignment_migrations migration
       LEFT JOIN relay_assignments assignment
         ON assignment.user_id = migration.user_id
        AND assignment.relay_host_id = migration.relay_host_id
       WHERE migration.source_cell_id = ? AND migration.target_cell_id = ?
         AND migration.completed_at IS NULL AND migration.aborted_at IS NULL
       ORDER BY migration.user_id, migration.relay_host_id`,
    [context.now(), sourceCellId, targetCellId]
  )
}
