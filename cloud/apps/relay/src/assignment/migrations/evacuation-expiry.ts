import { ASSIGNMENT_LIMITS } from '@orca-cloud/relay-contract/assignment-invariants'
import {
  activityLeaseById,
  activityUnitsForCell,
  migrationActivityId,
  pendingControlActivityId
} from '../activity/activity-lease-rows.js'
import { removeActivityLease } from '../activity/activity-lease-writes.js'
import { releaseSupersededControlConnectionReservations } from '../activity/control-connection-reservations.js'
import {
  assignmentRow,
  isDatabaseLockUnavailable,
  lockAssignmentActivities,
  lockCellInventory,
  lockControlConnectionReservations,
  warnSweepCellInventoryBusy
} from '../assignment-locks.js'
import { integer, optionalInteger, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import {
  ABANDONED_REGISTERED_MIGRATION,
  DURABLY_FENCED_MIGRATION_SOURCE,
  REGISTERED_MIGRATION_ABANDON_MS
} from './registered-migration-abandonment.js'
import { cellIsLive } from '../placement/cell-liveness.js'
import type { SqlRow } from '../../database/database.js'

export const STRANDED_MIGRATION_ABANDON_MS = REGISTERED_MIGRATION_ABANDON_MS

const ABORTABLE_EXPIRED_MIGRATION = `(
  (
    migration.target_registered_at IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM relay_post_drain_migration_pins pin
      WHERE pin.user_id = migration.user_id
        AND pin.relay_host_id = migration.relay_host_id
        AND pin.assignment_epoch = migration.assignment_epoch
    )
  )
  OR ${ABANDONED_REGISTERED_MIGRATION}
)`

export async function abortExpiredEvacuations(context: AssignmentStoreContext): Promise<number> {
  const now = context.now()
  const abandonedBefore = now - STRANDED_MIGRATION_ABANDON_MS
  const candidates = await context.database.query(
    `SELECT migration.user_id, migration.relay_host_id, migration.assignment_epoch
       FROM relay_assignment_migrations migration
       WHERE migration.expires_at <= ?
         AND migration.completed_at IS NULL AND migration.aborted_at IS NULL
         AND ${ABORTABLE_EXPIRED_MIGRATION}
       ORDER BY user_id, relay_host_id, assignment_epoch`,
    [now, now, abandonedBefore, abandonedBefore]
  )
  let aborted = 0
  let inventoryBusy = 0
  for (const candidate of candidates) {
    const didAbort = await context.database
      .transaction(async (transaction) => {
        const identity = {
          userId: text(candidate, 'user_id'),
          relayHostId: text(candidate, 'relay_host_id')
        }
        // Migration cleanup follows the same assignment-first order as evacuation.
        const assignment = await assignmentRow(transaction, identity)
        const assignmentEpoch = integer(candidate, 'assignment_epoch')
        const regionalAttempt = (
          await transaction.queryLocked(
            `SELECT attempt_id FROM relay_region_rehome_attempts
             WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?
               AND completed_at IS NULL AND aborted_at IS NULL`,
            [identity.userId, identity.relayHostId, assignmentEpoch]
          )
        )[0]
        const row = (
          await transaction.queryLocked(
            `SELECT migration.* FROM relay_assignment_migrations migration
             WHERE migration.user_id = ? AND migration.relay_host_id = ?
               AND migration.assignment_epoch = ?
               AND migration.expires_at <= ?
               AND migration.completed_at IS NULL AND migration.aborted_at IS NULL
               AND ${ABORTABLE_EXPIRED_MIGRATION}`,
            [
              identity.userId,
              identity.relayHostId,
              assignmentEpoch,
              now,
              now,
              abandonedBefore,
              abandonedBefore
            ]
          )
        )[0]
        if (!row) {
          return false
        }
        const targetCellId = text(row, 'target_cell_id')
        const activityLeases = await lockAssignmentActivities(transaction, identity)
        if (!assignment) {
          throw new Error('migration_assignment_missing')
        }
        const currentAssignmentEpoch = integer(assignment, 'assignment_epoch')
        const assignmentEpochMatches =
          text(assignment, 'cell_id') === targetCellId && currentAssignmentEpoch === assignmentEpoch
        const pendingTargetControl = activityLeaseById(
          activityLeases,
          pendingControlActivityId(assignmentEpoch)
        )
        const targetGrantIsFresh =
          assignmentEpochMatches &&
          pendingTargetControl !== undefined &&
          text(pendingTargetControl, 'cell_id') === targetCellId &&
          text(pendingTargetControl, 'activity_kind') === 'control' &&
          integer(pendingTargetControl, 'expires_at') > now
        const targetIsActive = activityLeases.some(
          (lease) =>
            text(lease, 'cell_id') === targetCellId &&
            text(lease, 'activity_kind') === 'control' &&
            text(lease, 'activity_id') !== pendingControlActivityId(assignmentEpoch)
        )
        if (targetGrantIsFresh) {
          return false
        }
        if (targetIsActive && assignmentEpochMatches) {
          // A committed target control is stronger evidence than a failed follow-up
          // write; repair the marker instead of rolling a live desktop backward.
          await transaction.query(
            `UPDATE relay_assignment_migrations
             SET target_registered_at = COALESCE(target_registered_at, ?), updated_at = ?
             WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
            [now, now, identity.userId, identity.relayHostId, assignmentEpoch]
          )
          return false
        }
        if (!assignmentEpochMatches) {
          if (currentAssignmentEpoch <= assignmentEpoch) {
            throw new Error('migration_assignment_mismatch')
          }
          // A newer assignment is authoritative regardless of where it landed.
          // Retire only this obsolete migration; never rewrite the newer epoch.
          const obsoleteLeases = [
            pendingControlActivityId(assignmentEpoch),
            migrationActivityId(assignmentEpoch)
          ]
            .map((activityId) => activityLeaseById(activityLeases, activityId))
            .filter((lease): lease is SqlRow => lease !== undefined)
          if (obsoleteLeases.length > 0) {
            await lockControlConnectionReservations(transaction, identity, 'nowait')
            await lockCellInventory(transaction, 'nowait')
          }
          for (const lease of obsoleteLeases) {
            await removeActivityLease(context, transaction, identity, lease, now)
          }
          await releaseSupersededControlConnectionReservations(
            transaction,
            identity,
            targetCellId,
            assignmentEpoch,
            now
          )
          await transaction.query(
            `UPDATE relay_assignment_migrations SET aborted_at = ?, updated_at = ?
             WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
            [now, now, identity.userId, identity.relayHostId, assignmentEpoch]
          )
          return true
        }
        await lockControlConnectionReservations(transaction, identity, 'nowait')
        const cells = await lockCellInventory(transaction, 'nowait')
        const sourceCellId = text(row, 'source_cell_id')
        const admissionRows = await transaction.query(
          `SELECT cell_id, admission_state, updated_at FROM relay_cell_admission
           WHERE cell_id IN (?, ?)`,
          [sourceCellId, targetCellId]
        )
        const sourceCell = cells.find((cell) => text(cell, 'cell_id') === sourceCellId)
        const targetCell = cells.find((cell) => text(cell, 'cell_id') === targetCellId)
        const sourceAdmission = admissionRows.find(
          (admission) => text(admission, 'cell_id') === sourceCellId
        )
        const targetAdmission = admissionRows.find(
          (admission) => text(admission, 'cell_id') === targetCellId
        )
        const registered = optionalInteger(row, 'target_registered_at') !== undefined
        const sourceIsDurablyFenced =
          registered &&
          (
            await transaction.query(
              `SELECT 1 FROM relay_assignment_migrations migration
               WHERE migration.user_id = ? AND migration.relay_host_id = ?
                 AND migration.assignment_epoch = ?
                 AND ${DURABLY_FENCED_MIGRATION_SOURCE}`,
              [identity.userId, identity.relayHostId, assignmentEpoch]
            )
          ).length === 1
        const retireOnTarget =
          registered &&
          activityUnitsForCell(activityLeases, sourceCellId) === 0 &&
          sourceCell !== undefined &&
          integer(sourceCell, 'enabled') === 0 &&
          sourceAdmission !== undefined &&
          text(sourceAdmission, 'admission_state') === 'existing-only' &&
          (integer(sourceAdmission, 'updated_at') <= abandonedBefore || sourceIsDurablyFenced) &&
          targetCell !== undefined &&
          integer(targetCell, 'enabled') === 1 &&
          targetAdmission !== undefined &&
          ['migration-only', 'general'].includes(text(targetAdmission, 'admission_state'))
        const rollbackReason =
          !registered ||
          (targetCell !== undefined &&
            integer(targetCell, 'enabled') === 0 &&
            targetAdmission !== undefined &&
            text(targetAdmission, 'admission_state') === 'existing-only' &&
            integer(targetAdmission, 'updated_at') <= abandonedBefore)
        const regionalRollbackSourceAvailable =
          !regionalAttempt ||
          (sourceCell !== undefined &&
            integer(sourceCell, 'enabled') === 1 &&
            sourceAdmission !== undefined &&
            text(sourceAdmission, 'admission_state') === 'general' &&
            (await cellIsLive(context, transaction, sourceCellId, now)))
        const rollbackToSource = rollbackReason && regionalRollbackSourceAvailable
        if (!retireOnTarget && !rollbackToSource) {
          return false
        }
        for (const activityId of [
          pendingControlActivityId(assignmentEpoch),
          migrationActivityId(assignmentEpoch)
        ]) {
          const lease = activityLeaseById(activityLeases, activityId)
          if (lease) {
            await removeActivityLease(context, transaction, identity, lease, now)
          }
        }
        await releaseSupersededControlConnectionReservations(
          transaction,
          identity,
          targetCellId,
          assignmentEpoch,
          now
        )
        if (retireOnTarget) {
          await transaction.query(
            `UPDATE relay_assignment_migrations SET completed_at = ?, updated_at = ?
             WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
            [now, now, identity.userId, identity.relayHostId, assignmentEpoch]
          )
          return true
        }
        await transaction.query(
          `UPDATE relay_assignments SET cell_id = ?, assignment_epoch = ?,
             lease_expires_at = ?, last_activity_at = ?
           WHERE user_id = ? AND relay_host_id = ?`,
          [
            sourceCellId,
            assignmentEpoch + 1,
            now + ASSIGNMENT_LIMITS.activityLeaseMs,
            now,
            identity.userId,
            identity.relayHostId
          ]
        )
        await transaction.query(
          `UPDATE relay_assignment_migrations SET aborted_at = ?, updated_at = ?
           WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
          [now, now, identity.userId, identity.relayHostId, assignmentEpoch]
        )
        if (regionalAttempt) {
          await transaction.query(
            `UPDATE relay_region_rehome_attempts SET aborted_at = ?, updated_at = ? WHERE attempt_id = ?`,
            [now, now, regionalAttempt.attempt_id]
          )
        }
        return true
      })
      .catch((error: unknown): boolean => {
        // Expiry is durable; another director settling this row is not a failure.
        // Invariant failures remain fatal so operators see corrupt migration state.
        if (!isDatabaseLockUnavailable(error)) {
          throw error
        }
        inventoryBusy++
        return false
      })
    if (didAbort) {
      aborted++
    }
  }
  warnSweepCellInventoryBusy('abort-expired-evacuations', inventoryBusy)
  return aborted
}
