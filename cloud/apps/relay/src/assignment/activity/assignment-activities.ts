import { ASSIGNMENT_LIMITS } from '@orca-cloud/relay-contract/assignment-invariants'
import {
  ACTIVITY_COLUMN,
  ACTIVITY_REQUEST_UNITS,
  activityKind,
  activityLeaseById,
  type AssignmentActivityKind,
  pendingControlActivityId,
  validateActivityId
} from './activity-lease-rows.js'
import {
  adjustActivityCount,
  removeActivityLease,
  removeSupersededSameCellControls,
  touchAssignment
} from './activity-lease-writes.js'
import {
  adjustCellReservationAtomically,
  commitCellReservationAtomically
} from './cell-reservation-units.js'
import { claimControlConnectionReservation } from './control-connection-reservations.js'
import { AssignmentIdentityQueue } from '../assignment-identity-queue.js'
import { assignmentRow, lockAssignmentActivities, lockCellRows } from '../assignment-locks.js'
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

export class AssignmentActivities {
  private readonly activityQueue = new AssignmentIdentityQueue()

  constructor(private readonly context: AssignmentStoreContext) {}

  async changeActivity(
    identity: AssignmentIdentity,
    kind: AssignmentActivityKind,
    delta: 1 | -1
  ): Promise<void> {
    await this.activityQueue.run(identity, async () => {
      const column = ACTIVITY_COLUMN[kind]
      const now = this.context.now()
      await this.context.database.transaction(async (transaction) => {
        const row = (
          await transaction.queryLocked(
            `SELECT * FROM relay_assignments WHERE user_id = ? AND relay_host_id = ?`,
            [identity.userId, identity.relayHostId]
          )
        )[0]
        if (!row) return
        const before = integer(row, column)
        const after = Math.max(0, before + delta)
        await transaction.query(
          `UPDATE relay_assignments SET ${column} = ?, lease_expires_at = ?, last_activity_at = ?
           WHERE user_id = ? AND relay_host_id = ?`,
          [
            after,
            now + ASSIGNMENT_LIMITS.activityLeaseMs,
            now,
            identity.userId,
            identity.relayHostId
          ]
        )
        const requestDelta = ACTIVITY_REQUEST_UNITS[kind] * (after - before)
        if (requestDelta !== 0) {
          await adjustCellReservationAtomically(
            this.context,
            transaction,
            text(row, 'cell_id'),
            requestDelta
          )
        }
      })
    })
  }

  async acquireActivity(
    identity: AssignmentIdentity,
    input: {
      activityId: string
      kind: AssignmentActivityKind
      cellId: string
      expiresAt?: number
    }
  ): Promise<void> {
    validateActivityId(input.activityId)
    await this.activityQueue.run(identity, async () => {
      const now = this.context.now()
      await this.context.database.transaction(async (transaction) => {
        const assignment = await assignmentRow(transaction, identity)
        if (!assignment) throw new Error('assignment_not_found')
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
          if (!migration) throw new Error('activity_cell_not_authoritative')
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
          await removeActivityLease(this.context, transaction, identity, existing, now)
          await adjustCellReservationAtomically(this.context, transaction, input.cellId, units)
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
          await commitCellReservationAtomically(this.context, transaction, input.cellId, units)
        }
      })
    })
  }

  async releaseActivity(identity: AssignmentIdentity, activityId: string): Promise<boolean> {
    validateActivityId(activityId)
    return await this.activityQueue.run(identity, async () => {
      const now = this.context.now()
      return await this.context.database.transaction(async (transaction) => {
        await assignmentRow(transaction, identity)
        const activityLeases = await lockAssignmentActivities(transaction, identity)
        const existing = activityLeaseById(activityLeases, activityId)
        if (!existing) return false
        await transaction.query(
          `DELETE FROM relay_assignment_activity_leases
           WHERE user_id = ? AND relay_host_id = ? AND activity_id = ?`,
          [identity.userId, identity.relayHostId, activityId]
        )
        await adjustActivityCount(transaction, identity, activityKind(existing), -1, now, now)
        // Release paths can safely defer the cell-row lock until their final write.
        await commitCellReservationAtomically(
          this.context,
          transaction,
          text(existing, 'cell_id'),
          -integer(existing, 'request_units')
        )
        return true
      })
    })
  }

  async activateControl(
    identity: AssignmentIdentity,
    input: ControlActivationInput
  ): Promise<string> {
    return (await this.activateControlOnce(identity, input, false)).activityId
  }

  // Flip-back returns deltas for one commitCellReservationDelta write per batch; separate cross-region re-registrations would convoy on the cell row.
  async activateControlDeferringCell(
    identity: AssignmentIdentity,
    input: ControlActivationInput
  ): Promise<{ activityId: string; reservationDelta: number }> {
    return await this.activateControlOnce(identity, input, true)
  }

  private async activateControlOnce(
    identity: AssignmentIdentity,
    input: ControlActivationInput,
    deferCell: boolean
  ): Promise<{ activityId: string; reservationDelta: number }> {
    const activityId = `control:${input.cellId}:${input.generation}`
    validateActivityId(activityId)
    return await this.activityQueue.run(identity, async () => {
      const now = this.context.now()
      return await this.context.database.transaction(async (transaction) => {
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
          await commitCellReservationAtomically(
            this.context,
            transaction,
            input.cellId,
            reservationDelta
          )
        }
        return { activityId, reservationDelta: deferCell ? reservationDelta : 0 }
      })
    })
  }
}
