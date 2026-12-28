import {
  activityLeaseById,
  activityUnitsForCell,
  migrationActivityId
} from '../activity/activity-lease-rows.js'
import { removeActivityLease } from '../activity/activity-lease-writes.js'
import { releaseSupersededControlConnectionReservations } from '../activity/control-connection-reservations.js'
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
  assertMigrationPair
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
    if (!row) {
      throw new Error('migration_not_found')
    }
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
