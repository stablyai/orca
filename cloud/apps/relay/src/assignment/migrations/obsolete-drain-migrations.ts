import { migrationActivityId, pendingControlActivityId } from '../activity/activity-lease-rows.js'
import { releaseSupersededControlConnectionReservations } from '../activity/control-connection-reservations.js'
import { assignmentRow, lockAssignmentActivities } from '../assignment-locks.js'
import { integer, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { SqlRow } from '../../database/database.js'

export async function retireObsoleteDrainMigrations(
  context: AssignmentStoreContext,
  sourceCellId: string
): Promise<void> {
  const candidates = await context.database.query(
    `SELECT migration.user_id, migration.relay_host_id,
         migration.assignment_epoch
       FROM relay_assignment_migrations migration
       JOIN relay_assignments assignment
         ON assignment.user_id = migration.user_id
        AND assignment.relay_host_id = migration.relay_host_id
       WHERE migration.source_cell_id = ?
         AND migration.completed_at IS NULL AND migration.aborted_at IS NULL
         AND assignment.assignment_epoch > migration.assignment_epoch
       ORDER BY migration.user_id, migration.relay_host_id`,
    [sourceCellId]
  )
  for (const candidate of candidates) {
    await retireObsoleteDrainMigration(context, sourceCellId, candidate)
  }
}

async function retireObsoleteDrainMigration(
  context: AssignmentStoreContext,
  sourceCellId: string,
  candidate: SqlRow
): Promise<void> {
  const now = context.now()
  await context.database.transaction(async (transaction) => {
    const identity = {
      userId: text(candidate, 'user_id'),
      relayHostId: text(candidate, 'relay_host_id')
    }
    const assignment = await assignmentRow(transaction, identity)
    const assignmentEpoch = integer(candidate, 'assignment_epoch')
    const migrationRow = (
      await transaction.queryLocked(
        `SELECT * FROM relay_assignment_migrations
           WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?
             AND source_cell_id = ?
             AND completed_at IS NULL AND aborted_at IS NULL`,
        [identity.userId, identity.relayHostId, assignmentEpoch, sourceCellId]
      )
    )[0]
    if (!migrationRow) {
      return
    }
    if (!assignment || integer(assignment, 'assignment_epoch') <= assignmentEpoch) {
      throw new Error('migration_assignment_mismatch')
    }
    const leases = await lockAssignmentActivities(transaction, identity)
    const obsoleteActivityIds = new Set([
      pendingControlActivityId(assignmentEpoch),
      migrationActivityId(assignmentEpoch)
    ])
    if (leases.some((lease) => obsoleteActivityIds.has(text(lease, 'activity_id')))) {
      throw new Error('migration_activity_topology_mismatch')
    }
    await releaseSupersededControlConnectionReservations(
      transaction,
      identity,
      text(migrationRow, 'target_cell_id'),
      assignmentEpoch,
      now
    )
    await transaction.query(
      `UPDATE relay_assignment_migrations SET aborted_at = ?, updated_at = ?
         WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
      [now, now, identity.userId, identity.relayHostId, assignmentEpoch]
    )
  })
}
