import { ASSIGNMENT_LIMITS } from '@orca-cloud/relay-contract/assignment-invariants'
import {
  ACTIVITY_REQUEST_UNITS,
  activityLeaseById,
  pendingControlActivityId,
  validateActivityId
} from './activity-lease-rows.js'
import {
  adjustActivityCount,
  removeSupersededSameCellControls,
  touchAssignment
} from './activity-lease-writes.js'
import { commitCellReservationAtomically } from './cell-reservation-units.js'
import { claimControlConnectionReservation } from './control-connection-reservations.js'
import { assignmentRow, lockAssignmentActivities } from '../assignment-locks.js'
import { integer, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { AssignmentIdentity } from '../assignment-types.js'

export type ControlActivationInput = {
  cellId: string
  assignmentEpoch: number
  generation: number
  idleRegionalRehome?: boolean
  cellIncarnation?: string
  connectionInclusionWatermark?: number
}

export async function activateControl(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity,
  input: ControlActivationInput
): Promise<string> {
  return (await activateControlOnce(context, identity, input, false)).activityId
}

// Flip-back returns deltas for one commitCellReservationDelta write per batch; separate cross-region re-registrations would convoy on the cell row.
export async function activateControlDeferringCell(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity,
  input: ControlActivationInput
): Promise<{ activityId: string; reservationDelta: number }> {
  return await activateControlOnce(context, identity, input, true)
}

async function activateControlOnce(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity,
  input: ControlActivationInput,
  deferCell: boolean
): Promise<{ activityId: string; reservationDelta: number }> {
  const activityId = `control:${input.cellId}:${input.generation}`
  validateActivityId(activityId)
  return await context.activityQueue.run(identity, async () => {
    const now = context.now()
    return await context.database.transaction(async (transaction) => {
      const assignment = await assignmentRow(transaction, identity)
      if (
        !assignment ||
        text(assignment, 'cell_id') !== input.cellId ||
        integer(assignment, 'assignment_epoch') !== input.assignmentEpoch
      ) {
        throw new Error('wrong_assignment')
      }
      const expiresAt = now + ASSIGNMENT_LIMITS.activityLeaseMs
      const activityLeases = await lockAssignmentActivities(transaction, identity)
      const existing = activityLeaseById(activityLeases, activityId)
      const pendingId = pendingControlActivityId(input.assignmentEpoch)
      const pending = activityLeaseById(activityLeases, pendingId)
      const retainedActivityId =
        existing || (pending && text(pending, 'cell_id') === input.cellId)
          ? existing
            ? activityId
            : pendingId
          : activityId
      // Accumulated, not applied: every cell-row write on this path is folded
      // into one conditional statement issued last, below.
      let reservationDelta = -(await removeSupersededSameCellControls(
        transaction,
        identity,
        activityLeases,
        input.cellId,
        retainedActivityId,
        now
      ))
      if (existing) {
        await transaction.query(
          `UPDATE relay_assignment_activity_leases SET expires_at = ?, updated_at = ?
             WHERE user_id = ? AND relay_host_id = ? AND activity_id = ?`,
          [expiresAt, now, identity.userId, identity.relayHostId, activityId]
        )
        await touchAssignment(transaction, identity, expiresAt, now)
      } else {
        if (pending && text(pending, 'cell_id') === input.cellId) {
          await transaction.query(
            `UPDATE relay_assignment_activity_leases
               SET activity_id = ?, expires_at = ?, updated_at = ?
               WHERE user_id = ? AND relay_host_id = ? AND activity_id = ?`,
            [activityId, expiresAt, now, identity.userId, identity.relayHostId, pendingId]
          )
          await touchAssignment(transaction, identity, expiresAt, now)
        } else {
          reservationDelta += ACTIVITY_REQUEST_UNITS.control
          await adjustActivityCount(transaction, identity, 'control', 1, expiresAt, now)
          await transaction.query(
            `INSERT INTO relay_assignment_activity_leases
               (user_id, relay_host_id, activity_id, activity_kind, cell_id,
                request_units, expires_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              identity.userId,
              identity.relayHostId,
              activityId,
              'control',
              input.cellId,
              1,
              expiresAt,
              now
            ]
          )
        }
      }
      await claimControlConnectionReservation(
        transaction,
        identity,
        input.cellId,
        input.assignmentEpoch,
        activityId,
        input.connectionInclusionWatermark,
        now
      )
      await transaction.query(
        `DELETE FROM relay_control_capabilities WHERE user_id = ? AND relay_host_id = ?
           AND NOT EXISTS (SELECT 1 FROM relay_assignment_activity_leases lease
             WHERE lease.user_id = relay_control_capabilities.user_id
               AND lease.relay_host_id = relay_control_capabilities.relay_host_id
               AND lease.activity_id = relay_control_capabilities.activity_id)`,
        [identity.userId, identity.relayHostId]
      )
      await transaction.query(
        `INSERT INTO relay_control_capabilities
           (user_id, relay_host_id, activity_id, cell_id, cell_incarnation, assignment_epoch, generation, finish_existing, idle_regional_rehome)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (user_id, relay_host_id, activity_id) DO UPDATE SET
             cell_incarnation = excluded.cell_incarnation, assignment_epoch = excluded.assignment_epoch,
             generation = excluded.generation, finish_existing = excluded.finish_existing, idle_regional_rehome = excluded.idle_regional_rehome`,
        [
          identity.userId,
          identity.relayHostId,
          activityId,
          input.cellId,
          input.cellIncarnation ?? '',
          input.assignmentEpoch,
          input.generation,
          0,
          input.idleRegionalRehome && input.cellIncarnation ? 1 : 0
        ]
      )
      // Write shared cell row only last and only for nonzero delta; holding it across a dozen remote round trips capped accepts at a few per second.
      if (reservationDelta !== 0 && !deferCell) {
        await commitCellReservationAtomically(context, transaction, input.cellId, reservationDelta)
      }
      return { activityId, reservationDelta: deferCell ? reservationDelta : 0 }
    })
  })
}
