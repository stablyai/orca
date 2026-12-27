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
import { cellIsLive } from '../placement/cell-liveness.js'
import {
  REGIONAL_REHOME_ARRIVAL_WINDOW_MS,
  type RegionalRehomeAbortReason
} from './regional-rehome-abort-reason.js'
import { REGIONAL_REHOME_MAX_REFRESH_MS } from './regional-rehome-lease-refresh.js'
import type { RegionalRehomeQuarantine } from './regional-rehome-quarantine.js'
import { cellAdmissionStates } from '../../cell/admission/cell-admission-selector.js'

// Unarrived hosts with no source activity waste one of eight migration slots; rollback leaves their original durable source for next reconnect.
export async function abortUnarrivedRegionalRehomes(
  context: AssignmentStoreContext,
  quarantine: RegionalRehomeQuarantine,
  limit = 100
): Promise<number> {
  return await rollBackStalledRegionalRehomes(context, quarantine, {
    sweep: 'abort-unarrived-regional-rehomes',
    minimumAttemptAgeMs: REGIONAL_REHOME_ARRIVAL_WINDOW_MS,
    abortReason: 'host_not_arrived',
    disableControl: false,
    limit
  })
}

// Only this last-resort sweep disables rehoming: surviving a day past dispatch means normal arrival rollback failed.
export async function abortExpiredRegionalRehomes(
  context: AssignmentStoreContext,
  quarantine: RegionalRehomeQuarantine,
  limit = 100
): Promise<number> {
  return await rollBackStalledRegionalRehomes(context, quarantine, {
    sweep: 'abort-expired-regional-rehomes',
    minimumAttemptAgeMs: REGIONAL_REHOME_MAX_REFRESH_MS,
    abortReason: 'max_refresh_expired',
    disableControl: true,
    limit
  })
}

async function rollBackStalledRegionalRehomes(
  context: AssignmentStoreContext,
  quarantine: RegionalRehomeQuarantine,
  input: {
    sweep: string
    minimumAttemptAgeMs: number
    abortReason: RegionalRehomeAbortReason
    disableControl: boolean
    limit: number
  }
): Promise<number> {
  const now = context.now()
  const dispatchedBefore = now - input.minimumAttemptAgeMs
  const quarantined = quarantine.quarantinedRegionalRehomeAttemptIds(now)
  const exclusion = quarantined.length
    ? ` AND attempt_id NOT IN (${quarantined.map(() => '?').join(', ')})`
    : ''
  const candidates = await context.database.query(
    `SELECT attempt_id, user_id, relay_host_id, assignment_epoch
       FROM relay_region_rehome_attempts
       WHERE completed_at IS NULL AND aborted_at IS NULL
         AND created_at <= ?${exclusion}
       ORDER BY created_at, attempt_id LIMIT ?`,
    [dispatchedBefore, ...quarantined, input.limit]
  )
  let aborted = 0
  let inventoryBusy = 0
  for (const candidate of candidates) {
    const identity = {
      userId: text(candidate, 'user_id'),
      relayHostId: text(candidate, 'relay_host_id')
    }
    const assignmentEpoch = integer(candidate, 'assignment_epoch')
    const attemptId = text(candidate, 'attempt_id')
    // Isolated like the completion sweep: one poisoned row must not stall
    // every later candidate.
    let changed = false
    try {
      changed = await context.database.transaction(async (transaction) => {
        const assignment = await assignmentRow(transaction, identity)
        const attempt = (
          await transaction.queryLocked(
            `SELECT * FROM relay_region_rehome_attempts
             WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
            [identity.userId, identity.relayHostId, assignmentEpoch]
          )
        )[0]
        const migration = (
          await transaction.queryLocked(
            `SELECT * FROM relay_assignment_migrations
             WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
            [identity.userId, identity.relayHostId, assignmentEpoch]
          )
        )[0]
        if (
          !assignment ||
          !attempt ||
          !migration ||
          optionalInteger(attempt, 'completed_at') !== undefined ||
          optionalInteger(attempt, 'aborted_at') !== undefined ||
          integer(attempt, 'created_at') > dispatchedBefore ||
          optionalInteger(migration, 'completed_at') !== undefined ||
          optionalInteger(migration, 'aborted_at') !== undefined
        ) {
          return false
        }
        const sourceCellId = text(attempt, 'source_cell_id')
        const targetCellId = text(attempt, 'target_cell_id')
        if (
          text(assignment, 'cell_id') !== targetCellId ||
          integer(assignment, 'assignment_epoch') !== assignmentEpoch
        ) {
          throw new Error('regional_rehome_assignment_mismatch')
        }
        const leases = await lockAssignmentActivities(transaction, identity)
        if (activityUnitsForCell(leases, sourceCellId) > 0) {
          return false
        }
        const targetActive = leases.some(
          (lease) =>
            text(lease, 'cell_id') === targetCellId &&
            text(lease, 'activity_kind') === 'control' &&
            !text(lease, 'activity_id').startsWith('control-pending:') &&
            integer(lease, 'expires_at') > now
        )
        if (targetActive) {
          return false
        }
        await lockControlConnectionReservations(transaction, identity, 'nowait')
        const cells = await lockCellInventory(transaction, 'nowait')
        const source = cells.find((cell) => text(cell, 'cell_id') === sourceCellId)
        const admission = await cellAdmissionStates(transaction)
        if (
          !source ||
          integer(source, 'enabled') !== 1 ||
          admission.get(sourceCellId) !== 'general' ||
          !(await cellIsLive(context, transaction, sourceCellId, now))
        ) {
          return false
        }
        for (const activityId of [
          pendingControlActivityId(assignmentEpoch),
          migrationActivityId(assignmentEpoch)
        ]) {
          const lease = activityLeaseById(leases, activityId)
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
        await transaction.query(
          `UPDATE relay_region_rehome_attempts
           SET aborted_at = ?, abort_reason = ?, updated_at = ?
           WHERE attempt_id = ?`,
          [now, input.abortReason, now, text(attempt, 'attempt_id')]
        )
        // Only last-resort expiry disables the feature; a laptop closing mid-move is not evidence rehoming is unsafe.
        if (input.disableControl) {
          await transaction.query(
            `UPDATE relay_region_rehome_control
             SET generation = generation + 1, enabled = 0, updated_at = ?
             WHERE control_id = 'global' AND enabled = 1`,
            [now]
          )
        }
        return true
      })
      quarantine.clearFailures(attemptId)
    } catch (error) {
      if (isDatabaseLockUnavailable(error)) {
        inventoryBusy++
      } else {
        quarantine.recordRegionalRehomeCandidateFailure('abort', attemptId, now, error)
      }
    }
    if (changed) {
      aborted++
    }
  }
  warnSweepCellInventoryBusy(input.sweep, inventoryBusy)
  return aborted
}
