import {
  ACTIVITY_COLUMN,
  activityKind,
  type AssignmentActivityKind,
  emptyActivityCounts
} from './activity-lease-rows.js'
import { lockCellRows } from '../assignment-locks.js'
import { integer, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'

export async function reconcileReservationAccounting(
  context: AssignmentStoreContext,
  sourceCellId: string,
  targetCellId: string
): Promise<void> {
  const now = context.now()
  const drift = await context.database.transaction(async (transaction) => {
    // Reconciliation takes the same assignment→activity→cell order as live
    // mutations so correcting drift never races a credential or socket lease.
    const assignments = await transaction.queryLocked(
      `SELECT assignment.* FROM relay_assignments assignment
         WHERE assignment.cell_id IN (?, ?) OR EXISTS (
           SELECT 1 FROM relay_assignment_activity_leases scoped_lease
           WHERE scoped_lease.user_id = assignment.user_id
             AND scoped_lease.relay_host_id = assignment.relay_host_id
             AND scoped_lease.cell_id IN (?, ?)
         )
         ORDER BY assignment.user_id, assignment.relay_host_id`,
      [sourceCellId, targetCellId, sourceCellId, targetCellId]
    )
    const leases = await transaction.queryLocked(
      `SELECT lease.* FROM relay_assignment_activity_leases lease
         WHERE lease.cell_id IN (?, ?) OR EXISTS (
           SELECT 1 FROM relay_assignments assignment
           WHERE assignment.user_id = lease.user_id
             AND assignment.relay_host_id = lease.relay_host_id
             AND (
               assignment.cell_id IN (?, ?) OR EXISTS (
                 SELECT 1 FROM relay_assignment_activity_leases scoped_lease
                 WHERE scoped_lease.user_id = lease.user_id
                   AND scoped_lease.relay_host_id = lease.relay_host_id
                   AND scoped_lease.cell_id IN (?, ?)
               )
             )
         )
         ORDER BY lease.user_id, lease.relay_host_id, lease.activity_id`,
      [sourceCellId, targetCellId, sourceCellId, targetCellId, sourceCellId, targetCellId]
    )
    // Lock only the two repaired cells; this existence check reads the reconcileCells-owned table unlocked instead of holding the fleet.
    const cellIds = new Set(
      (await transaction.query(`SELECT cell_id FROM relay_cells`)).map((row) =>
        text(row, 'cell_id')
      )
    )
    const cells = await lockCellRows(transaction, [sourceCellId, targetCellId], 'pool-default')
    // The counter is written as an absolute, so its units are read after the
    // cell lock: a lease committed since the read above already bumped it.
    const cellUnits = new Map(
      (
        await transaction.query(
          `SELECT cell_id, SUM(request_units) AS units
             FROM relay_assignment_activity_leases
             WHERE cell_id IN (?, ?) GROUP BY cell_id`,
          [sourceCellId, targetCellId]
        )
      ).map((row) => [text(row, 'cell_id'), integer(row, 'units')])
    )
    const assignmentKeys = new Set(
      assignments.map((row) => assignmentKey(text(row, 'user_id'), text(row, 'relay_host_id')))
    )
    const assignmentCounts = new Map<
      string,
      { counts: Record<AssignmentActivityKind, number>; leaseExpiresAt: number }
    >()

    for (const lease of leases) {
      const key = assignmentKey(text(lease, 'user_id'), text(lease, 'relay_host_id'))
      if (!assignmentKeys.has(key)) {
        throw new Error('activity_lease_assignment_missing')
      }
      const cellId = text(lease, 'cell_id')
      if (!cellIds.has(cellId)) {
        throw new Error('activity_lease_cell_missing')
      }
      const current = assignmentCounts.get(key) ?? {
        counts: emptyActivityCounts(),
        leaseExpiresAt: 0
      }
      const kind = activityKind(lease)
      current.counts[kind]++
      current.leaseExpiresAt = Math.max(current.leaseExpiresAt, integer(lease, 'expires_at'))
      assignmentCounts.set(key, current)
    }

    for (const row of assignments) {
      const current = assignmentCounts.get(
        assignmentKey(text(row, 'user_id'), text(row, 'relay_host_id'))
      )
      const counts = current?.counts ?? emptyActivityCounts()
      const differs = (Object.keys(ACTIVITY_COLUMN) as AssignmentActivityKind[]).some(
        (kind) => integer(row, ACTIVITY_COLUMN[kind]) !== counts[kind]
      )
      const expiryDiffers =
        current !== undefined && integer(row, 'lease_expires_at') !== current.leaseExpiresAt
      if (!differs && !expiryDiffers) {
        continue
      }
      await transaction.query(
        `UPDATE relay_assignments SET reserved_controls = ?, reserved_splices = ?,
             reserved_invites = ?, pending_installs = ?, pending_confirmations = ?,
             migration_leases = ?, lease_expires_at = ?
           WHERE user_id = ? AND relay_host_id = ?`,
        [
          counts.control,
          counts.splice,
          counts.invite,
          counts.install,
          counts.confirmation,
          counts.migration,
          current?.leaseExpiresAt ?? integer(row, 'lease_expires_at'),
          text(row, 'user_id'),
          text(row, 'relay_host_id')
        ]
      )
    }

    const corrected: { cellId: string; reservedRequests: number; leaseUnits: number }[] = []
    for (const row of cells) {
      const cellId = text(row, 'cell_id')
      const expected = cellUnits.get(cellId) ?? 0
      if (expected > integer(row, 'capacity_requests')) {
        throw new Error('relay_capacity_exhausted')
      }
      if (integer(row, 'reserved_requests') === expected) {
        continue
      }
      await transaction.query(
        `UPDATE relay_cells SET reserved_requests = ?, updated_at = ? WHERE cell_id = ?`,
        [expected, now, cellId]
      )
      corrected.push({
        cellId,
        reservedRequests: integer(row, 'reserved_requests'),
        leaseUnits: expected
      })
    }
    return corrected
  })
  // Logged after COMMIT so a retried transaction reports each correction once.
  for (const sample of drift) {
    console.warn(JSON.stringify({ event: 'orca_relay_reservation_drift', ...sample }))
  }
}

function assignmentKey(userId: string, relayHostId: string): string {
  return `${userId}\u0000${relayHostId}`
}
