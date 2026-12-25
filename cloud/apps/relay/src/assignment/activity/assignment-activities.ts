import { ASSIGNMENT_LIMITS } from '@orca-cloud/relay-contract/assignment-invariants'
import {
  ACTIVITY_COLUMN,
  ACTIVITY_REQUEST_UNITS,
  activityKind,
  activityLeaseById,
  type AssignmentActivityKind,
  validateActivityId
} from './activity-lease-rows.js'
import {
  adjustActivityCount,
  removeActivityLease,
  touchAssignment
} from './activity-lease-writes.js'
import {
  adjustCellReservationAtomically,
  commitCellReservationAtomically
} from './cell-reservation-units.js'
import { assignmentRow, lockAssignmentActivities, lockCellRows } from '../assignment-locks.js'
import { integer, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { AssignmentIdentity } from '../assignment-types.js'

export async function changeActivity(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity,
  kind: AssignmentActivityKind,
  delta: 1 | -1
): Promise<void> {
  await context.activityQueue.run(identity, async () => {
    const column = ACTIVITY_COLUMN[kind]
    const now = context.now()
    await context.database.transaction(async (transaction) => {
      const row = (
        await transaction.queryLocked(
          `SELECT * FROM relay_assignments WHERE user_id = ? AND relay_host_id = ?`,
          [identity.userId, identity.relayHostId]
        )
      )[0]
      if (!row) {
        return
      }
      const before = integer(row, column)
      const after = Math.max(0, before + delta)
      await transaction.query(
        `UPDATE relay_assignments SET ${column} = ?, lease_expires_at = ?, last_activity_at = ?
           WHERE user_id = ? AND relay_host_id = ?`,
        [after, now + ASSIGNMENT_LIMITS.activityLeaseMs, now, identity.userId, identity.relayHostId]
      )
      const requestDelta = ACTIVITY_REQUEST_UNITS[kind] * (after - before)
      if (requestDelta !== 0) {
        await adjustCellReservationAtomically(
          context,
          transaction,
          text(row, 'cell_id'),
          requestDelta
        )
      }
    })
  })
}

export async function acquireActivity(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity,
  input: {
    activityId: string
    kind: AssignmentActivityKind
    cellId: string
    expiresAt?: number
  }
): Promise<void> {
  validateActivityId(input.activityId)
  await context.activityQueue.run(identity, async () => {
    const now = context.now()
    await context.database.transaction(async (transaction) => {
      const assignment = await assignmentRow(transaction, identity)
      if (!assignment) {
        throw new Error('assignment_not_found')
      }
      const assignmentCellId = text(assignment, 'cell_id')
      if (input.cellId !== assignmentCellId) {
        // Origin controls may renew work only while the exact forward
        // migration is active; completion must fence late source activity.
        const migration = (
          await transaction.queryLocked(
            `SELECT assignment_epoch FROM relay_assignment_migrations
               WHERE user_id = ? AND relay_host_id = ?
                 AND source_cell_id = ? AND target_cell_id = ?
                 AND assignment_epoch = ?
                 AND completed_at IS NULL AND aborted_at IS NULL`,
            [
              identity.userId,
              identity.relayHostId,
              input.cellId,
              assignmentCellId,
              integer(assignment, 'assignment_epoch')
            ]
          )
        )[0]
        if (!migration) {
          throw new Error('activity_cell_not_authoritative')
        }
      }
      const activityLeases = await lockAssignmentActivities(transaction, identity)
      const existing = activityLeaseById(activityLeases, input.activityId)
      const expiresAt = input.expiresAt ?? now + ASSIGNMENT_LIMITS.activityLeaseMs
      if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) {
        throw new Error('invalid_activity_expiry')
      }
      if (
        existing &&
        text(existing, 'activity_kind') === input.kind &&
        text(existing, 'cell_id') === input.cellId
      ) {
        await transaction.query(
          `UPDATE relay_assignment_activity_leases SET expires_at = ?, updated_at = ?
             WHERE user_id = ? AND relay_host_id = ? AND activity_id = ?`,
          [expiresAt, now, identity.userId, identity.relayHostId, input.activityId]
        )
        await touchAssignment(transaction, identity, expiresAt, now)
        return
      }
      const units = ACTIVITY_REQUEST_UNITS[input.kind]
      if (existing) {
        // Client activity IDs can change cells; lock both touched rows in inventory’s cell_id order to prevent cycles.
        await lockCellRows(transaction, [text(existing, 'cell_id'), input.cellId])
        await removeActivityLease(context, transaction, identity, existing, now)
        await adjustCellReservationAtomically(context, transaction, input.cellId, units)
      }
      await adjustActivityCount(transaction, identity, input.kind, 1, expiresAt, now)
      await transaction.query(
        `INSERT INTO relay_assignment_activity_leases
           (user_id, relay_host_id, activity_id, activity_kind, cell_id,
            request_units, expires_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          identity.userId,
          identity.relayHostId,
          input.activityId,
          input.kind,
          input.cellId,
          units,
          expiresAt,
          now
        ]
      )
      // Keep the contended cell row locked for only the final write and commit.
      if (!existing) {
        await commitCellReservationAtomically(context, transaction, input.cellId, units)
      }
    })
  })
}

export async function releaseActivity(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity,
  activityId: string
): Promise<boolean> {
  validateActivityId(activityId)
  return await context.activityQueue.run(identity, async () => {
    const now = context.now()
    return await context.database.transaction(async (transaction) => {
      await assignmentRow(transaction, identity)
      const activityLeases = await lockAssignmentActivities(transaction, identity)
      const existing = activityLeaseById(activityLeases, activityId)
      if (!existing) {
        return false
      }
      await transaction.query(
        `DELETE FROM relay_assignment_activity_leases
           WHERE user_id = ? AND relay_host_id = ? AND activity_id = ?`,
        [identity.userId, identity.relayHostId, activityId]
      )
      await adjustActivityCount(transaction, identity, activityKind(existing), -1, now, now)
      // Release paths can safely defer the cell-row lock until their final write.
      await commitCellReservationAtomically(
        context,
        transaction,
        text(existing, 'cell_id'),
        -integer(existing, 'request_units')
      )
      return true
    })
  })
}
