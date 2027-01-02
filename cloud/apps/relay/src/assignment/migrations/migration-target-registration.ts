import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { AssignmentIdentity } from '../assignment-types.js'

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
    if (!rows[0]) {
      return false
    }
    await transaction.query(
      `UPDATE relay_assignment_migrations
         SET target_registered_at = COALESCE(target_registered_at, ?), updated_at = ?
         WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
      [now, now, identity.userId, identity.relayHostId, input.assignmentEpoch]
    )
    return true
  })
}
