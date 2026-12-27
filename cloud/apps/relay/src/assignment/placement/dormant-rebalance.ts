import {
  ASSIGNMENT_LIMITS,
  mayNormallyReassign
} from '@orca-cloud/relay-contract/assignment-invariants'
import { assignmentActivity } from '../activity/activity-lease-rows.js'
import { insertPendingControlLease } from '../activity/activity-lease-writes.js'
import { adjustCellReservation } from '../activity/cell-reservation-units.js'
import { releaseSupersededControlConnectionReservations } from '../activity/control-connection-reservations.js'
import {
  assignmentRow,
  lockAssignmentActivities,
  lockCellInventory,
  lockControlConnectionReservations
} from '../assignment-locks.js'
import { cellFromRow, integer, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { AssignmentIdentity, RelayAssignment } from '../assignment-types.js'
import { assertCellConnectionHeadroom } from './cell-connection-headroom.js'
import { cellIsLive, cellRegion } from './cell-liveness.js'
import { cellAdmissionStates } from '../../cell/admission/cell-admission-selector.js'

export async function rebalanceDormant(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity,
  targetCellId: string
): Promise<RelayAssignment> {
  const now = context.now()
  await context.reserveModes.reserveModeCells()
  return await context.database.transaction(async (transaction) => {
    const assignment = await assignmentRow(transaction, identity)
    if (!assignment) {
      throw new Error('assignment_not_found')
    }
    if (!mayNormallyReassign(assignmentActivity(assignment), now)) {
      throw new Error('assignment_active')
    }
    const sourceCellId = text(assignment, 'cell_id')
    if (sourceCellId === targetCellId) {
      throw new Error('target_matches_source')
    }
    await context.reserveModes.refuseReserveCell(sourceCellId, transaction)
    await context.reserveModes.refuseReserveCell(targetCellId, transaction)
    await lockAssignmentActivities(transaction, identity)
    await lockControlConnectionReservations(transaction, identity)
    const cells = await lockCellInventory(transaction, 'request')
    const admission = await cellAdmissionStates(transaction)
    const targetRow = cells.find(
      (row) => text(row, 'cell_id') === targetCellId && admission.get(targetCellId) === 'general'
    )
    if (!targetRow) {
      throw new Error('target_cell_unavailable')
    }
    if (!(await cellIsLive(context, transaction, targetCellId, now))) {
      throw new Error('target_cell_unavailable')
    }
    await assertCellConnectionHeadroom(context, transaction, targetCellId)
    const target = cellFromRow(targetRow, await cellRegion(transaction, targetCellId))
    await adjustCellReservation(context, transaction, targetCellId, 1)
    const assignmentEpoch = integer(assignment, 'assignment_epoch') + 1
    const leaseExpiresAt = now + ASSIGNMENT_LIMITS.activityLeaseMs
    await transaction.query(
      `UPDATE relay_assignments SET cell_id = ?, assignment_epoch = ?,
           reserved_controls = 1, lease_expires_at = ?, last_activity_at = ?
         WHERE user_id = ? AND relay_host_id = ?`,
      [targetCellId, assignmentEpoch, leaseExpiresAt, now, identity.userId, identity.relayHostId]
    )
    await releaseSupersededControlConnectionReservations(
      transaction,
      identity,
      sourceCellId,
      assignmentEpoch - 1,
      now
    )
    await insertPendingControlLease(transaction, identity, targetCellId, assignmentEpoch, now)
    return {
      ...identity,
      ...target,
      assignmentEpoch,
      leaseExpiresAt
    }
  })
}
