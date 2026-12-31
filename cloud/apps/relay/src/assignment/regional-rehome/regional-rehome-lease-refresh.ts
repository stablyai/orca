import { ASSIGNMENT_LIMITS } from '@orca-cloud/relay-contract/assignment-invariants'
import { migrationActivityId, pendingControlActivityId } from '../activity/activity-lease-rows.js'
import {
  assignmentRow,
  isDatabaseLockUnavailable,
  lockAssignmentActivities
} from '../assignment-locks.js'
import { integer, optionalInteger, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { RegionalRehomeQuarantine } from './regional-rehome-quarantine.js'

const REGIONAL_REHOME_UNREGISTERED_REFRESH_MS = 5 * 60_000
export const REGIONAL_REHOME_MAX_REFRESH_MS = 24 * 60 * 60_000

export async function refreshRegionalRehomeLeases(
  context: AssignmentStoreContext,
  quarantine: RegionalRehomeQuarantine,
  limit = 100
): Promise<number> {
  const now = context.now()
  const quarantined = quarantine.quarantinedRegionalRehomeAttemptIds(now)
  const exclusion = quarantined.length
    ? ` AND attempt_id NOT IN (${quarantined.map(() => '?').join(', ')})`
    : ''
  const candidates = await context.database.query(
    `SELECT attempt_id, user_id, relay_host_id, assignment_epoch
       FROM relay_region_rehome_attempts
       WHERE completed_at IS NULL AND aborted_at IS NULL${exclusion}
       ORDER BY updated_at, attempt_id LIMIT ?`,
    [...quarantined, limit]
  )
  let refreshed = 0
  for (const candidate of candidates) {
    const identity = {
      userId: text(candidate, 'user_id'),
      relayHostId: text(candidate, 'relay_host_id')
    }
    const assignmentEpoch = integer(candidate, 'assignment_epoch')
    const attemptId = text(candidate, 'attempt_id')
    try {
      const changed = await context.database.transaction(async (transaction) => {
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
        if (attempt && attempt.completed_at == null && attempt.aborted_at == null) {
          await transaction.query(
            `UPDATE relay_region_rehome_attempts SET updated_at = ? WHERE attempt_id = ?`,
            [now, attempt.attempt_id]
          )
        }
        if (
          !assignment ||
          !attempt ||
          !migration ||
          optionalInteger(attempt, 'completed_at') !== undefined ||
          optionalInteger(attempt, 'aborted_at') !== undefined ||
          optionalInteger(migration, 'completed_at') !== undefined ||
          optionalInteger(migration, 'aborted_at') !== undefined
        ) {
          return false
        }
        const attemptAgeMs = now - integer(attempt, 'created_at')
        if (attemptAgeMs >= REGIONAL_REHOME_MAX_REFRESH_MS) {
          return false
        }
        if (
          optionalInteger(migration, 'target_registered_at') === undefined &&
          attemptAgeMs >= REGIONAL_REHOME_UNREGISTERED_REFRESH_MS
        ) {
          await transaction.query(
            `UPDATE relay_assignment_activity_leases
             SET expires_at = CASE WHEN expires_at < ? THEN expires_at ELSE ? END,
                 updated_at = ?
             WHERE user_id = ? AND relay_host_id = ?
               AND activity_id IN (?, ?)`,
            [
              now,
              now,
              now,
              identity.userId,
              identity.relayHostId,
              pendingControlActivityId(assignmentEpoch),
              migrationActivityId(assignmentEpoch)
            ]
          )
          await transaction.query(
            `UPDATE relay_assignment_migrations
             SET expires_at = CASE WHEN expires_at < ? THEN expires_at ELSE ? END,
                 updated_at = ?
             WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
            [now, now, now, identity.userId, identity.relayHostId, assignmentEpoch]
          )
          return false
        }
        const leases = await lockAssignmentActivities(transaction, identity)
        const protectedIds = new Set([
          pendingControlActivityId(assignmentEpoch),
          migrationActivityId(assignmentEpoch)
        ])
        const protectedLeases = leases.filter((lease) =>
          protectedIds.has(text(lease, 'activity_id'))
        )
        if (protectedLeases.length === 0) {
          return false
        }
        const expiresAt = now + ASSIGNMENT_LIMITS.migrationLeaseMs
        await transaction.query(
          `UPDATE relay_assignment_activity_leases
           SET expires_at = ?, updated_at = ?
           WHERE user_id = ? AND relay_host_id = ?
             AND activity_id IN (?, ?)`,
          [
            expiresAt,
            now,
            identity.userId,
            identity.relayHostId,
            pendingControlActivityId(assignmentEpoch),
            migrationActivityId(assignmentEpoch)
          ]
        )
        await transaction.query(
          `UPDATE relay_assignment_migrations SET expires_at = ?, updated_at = ?
           WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
          [expiresAt, now, identity.userId, identity.relayHostId, assignmentEpoch]
        )
        await transaction.query(
          `UPDATE relay_assignments SET lease_expires_at =
             CASE WHEN lease_expires_at > ? THEN lease_expires_at ELSE ? END,
             last_activity_at = ?
           WHERE user_id = ? AND relay_host_id = ?`,
          [expiresAt, expiresAt, now, identity.userId, identity.relayHostId]
        )
        return true
      })
      if (changed) {
        refreshed++
      }
      quarantine.clearFailures(attemptId)
    } catch (error) {
      if (!isDatabaseLockUnavailable(error)) {
        quarantine.recordRegionalRehomeCandidateFailure('refresh', attemptId, now, error)
      }
    }
  }
  return refreshed
}
