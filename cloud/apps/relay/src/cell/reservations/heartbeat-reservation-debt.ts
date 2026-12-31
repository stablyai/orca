import { integer, text } from '../../assignment/assignment-rows.js'
import type { AssignmentStoreContext } from '../../assignment/assignment-store-context.js'

export async function releaseHeartbeatConnectionReservationDebt(
  context: AssignmentStoreContext,
  cellId: string,
  cellIncarnation: string,
  inclusionWatermark: number,
  now: number
): Promise<void> {
  await context.database.transaction(async (transaction) => {
    const runtime = (
      await transaction.queryLocked(`SELECT * FROM relay_cell_runtime WHERE cell_id = ?`, [cellId])
    )[0]
    const snapshot = (
      await transaction.queryLocked(
        `SELECT * FROM relay_cell_connection_snapshots WHERE cell_id = ?`,
        [cellId]
      )
    )[0]
    if (
      !runtime ||
      !snapshot ||
      text(runtime, 'cell_incarnation') !== cellIncarnation ||
      text(snapshot, 'cell_incarnation') !== cellIncarnation ||
      integer(snapshot, 'inclusion_watermark') !== inclusionWatermark
    ) {
      return
    }
    await transaction.query(
      `UPDATE relay_control_connection_reservations
         SET state = 'released', released_at = ?, updated_at = ?
         WHERE cell_id = ? AND state = 'claimed'
           AND inclusion_watermark IS NOT NULL
           AND inclusion_watermark <= ?`,
      [now, now, cellId, inclusionWatermark]
    )
    await transaction.query(
      `UPDATE relay_control_connection_reservations
         SET state = 'released', released_at = ?, updated_at = ?
         WHERE reservation_id IN (
           SELECT duplicate.reservation_id
           FROM relay_control_connection_reservations duplicate
           WHERE duplicate.cell_id = ?
             AND duplicate.state = 'late-arrival-debt'
             AND duplicate.claim_activity_id IS NULL
             AND duplicate.timeout_at <= ?
             AND EXISTS (
               SELECT 1
               FROM relay_control_connection_reservations retained
               WHERE retained.user_id = duplicate.user_id
                 AND retained.relay_host_id = duplicate.relay_host_id
                 AND retained.assignment_epoch = duplicate.assignment_epoch
                 AND retained.cell_id = duplicate.cell_id
                 AND retained.state = 'late-arrival-debt'
                 AND retained.claim_activity_id IS NULL
                 AND retained.timeout_at <= ?
                 AND (
                   retained.created_at < duplicate.created_at OR
                   (
                     retained.created_at = duplicate.created_at AND
                     retained.reservation_id < duplicate.reservation_id
                   )
                 )
             )
        )`,
      [now, now, cellId, now, now]
    )
    await transaction.query(
      `UPDATE relay_control_connection_reservations
         SET state = 'released', released_at = ?, updated_at = ?
         WHERE cell_id = ? AND state = 'late-arrival-debt'
           AND claim_activity_id IS NULL AND timeout_at <= ?
           AND EXISTS (
             SELECT 1 FROM relay_assignments assignment
             WHERE assignment.user_id =
                 relay_control_connection_reservations.user_id
               AND assignment.relay_host_id =
                 relay_control_connection_reservations.relay_host_id
               AND assignment.assignment_epoch >
                 relay_control_connection_reservations.assignment_epoch
           )
           AND EXISTS (
             SELECT 1 FROM relay_assignment_migrations migration
             WHERE migration.user_id =
                 relay_control_connection_reservations.user_id
               AND migration.relay_host_id =
                 relay_control_connection_reservations.relay_host_id
               AND migration.assignment_epoch =
                 relay_control_connection_reservations.assignment_epoch
               AND migration.target_cell_id =
                 relay_control_connection_reservations.cell_id
               AND migration.aborted_at IS NOT NULL
           )`,
      [now, now, cellId, now]
    )
  })
}
