import {
  activityCounts,
  activityLeaseById,
  activityUnitsForCell,
  migrationActivityId
} from '../activity/activity-lease-rows.js'
import { removeActivityLease } from '../activity/activity-lease-writes.js'
import {
  assignmentRow,
  isDatabaseLockUnavailable,
  lockAssignmentActivities,
  lockCellInventory,
  warnSweepCellInventoryBusy
} from '../assignment-locks.js'
import { integer, optionalInteger, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { AssignmentIdentity } from '../assignment-types.js'
import { assertAssignmentActivityAccounting } from '../migrations/migration-checks.js'
import { disableRegionalRehomeControl } from './regional-rehome-control.js'
import type { RegionalRehomeQuarantine } from './regional-rehome-quarantine.js'
import { cellAdmissionStates } from '../../cell/admission/cell-admission-selector.js'
import type { RelayDatabase, SqlRow } from '../../database/database.js'

export async function completeReadyRegionalRehomes(
  context: AssignmentStoreContext,
  quarantine: RegionalRehomeQuarantine,
  limit = 10
): Promise<number> {
  const now = context.now()
  const quarantined = quarantine.quarantinedRegionalRehomeAttemptIds(now)
  const exclusion = quarantined.length
    ? ` AND attempt.attempt_id NOT IN (${quarantined.map(() => '?').join(', ')})`
    : ''
  const candidates = await context.database.query(
    `SELECT attempt.attempt_id, attempt.user_id, attempt.relay_host_id,
         attempt.assignment_epoch
       FROM relay_region_rehome_attempts attempt
       JOIN relay_assignment_migrations migration
         ON migration.user_id = attempt.user_id
        AND migration.relay_host_id = attempt.relay_host_id
        AND migration.assignment_epoch = attempt.assignment_epoch
       WHERE attempt.completed_at IS NULL AND attempt.aborted_at IS NULL
         AND migration.target_registered_at IS NOT NULL
         AND migration.completed_at IS NULL AND migration.aborted_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM relay_assignment_activity_leases source_lease
           WHERE source_lease.user_id = attempt.user_id
             AND source_lease.relay_host_id = attempt.relay_host_id
             AND source_lease.cell_id = attempt.source_cell_id
         )${exclusion}
       ORDER BY attempt.created_at, attempt.attempt_id
       LIMIT ?`,
    [...quarantined, limit]
  )
  let completed = 0
  let inventoryBusy = 0
  for (const candidate of candidates) {
    // One poisoned row must not stall every later candidate: an invariant
    // throw here blocked fleet completions head-of-line in production.
    const attemptId = text(candidate, 'attempt_id')
    try {
      const changed = await completeRegionalRehomeCandidate(
        context,
        {
          userId: text(candidate, 'user_id'),
          relayHostId: text(candidate, 'relay_host_id')
        },
        integer(candidate, 'assignment_epoch'),
        now
      )
      if (changed) {
        completed++
      }
      quarantine.clearFailures(attemptId)
    } catch (error) {
      if (isDatabaseLockUnavailable(error)) {
        inventoryBusy++
        continue
      }
      quarantine.recordRegionalRehomeCandidateFailure('complete', attemptId, now, error)
    }
  }
  warnSweepCellInventoryBusy('complete-ready-regional-rehomes', inventoryBusy)
  return completed
}

async function completeRegionalRehomeCandidate(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity,
  assignmentEpoch: number,
  now: number
): Promise<boolean> {
  return await context.database.transaction(async (transaction) => {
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
      !attempt ||
      !migration ||
      optionalInteger(attempt, 'completed_at') !== undefined ||
      optionalInteger(attempt, 'aborted_at') !== undefined ||
      optionalInteger(migration, 'target_registered_at') === undefined ||
      optionalInteger(migration, 'completed_at') !== undefined ||
      optionalInteger(migration, 'aborted_at') !== undefined
    ) {
      return false
    }
    const sourceCellId = text(attempt, 'source_cell_id')
    const targetCellId = text(attempt, 'target_cell_id')
    if (
      !assignment ||
      text(assignment, 'cell_id') !== targetCellId ||
      integer(assignment, 'assignment_epoch') !== assignmentEpoch ||
      text(migration, 'source_cell_id') !== sourceCellId ||
      text(migration, 'target_cell_id') !== targetCellId
    ) {
      throw new Error('regional_rehome_assignment_mismatch')
    }
    const leases = await lockAssignmentActivities(transaction, identity)
    if (activityUnitsForCell(leases, sourceCellId) !== 0) {
      return false
    }
    await repairAssignmentActivityCounts(
      transaction,
      identity,
      text(attempt, 'attempt_id'),
      assignment,
      leases,
      migration
    )
    const cells = await lockCellInventory(transaction, 'nowait')
    const target = cells.find((cell) => text(cell, 'cell_id') === targetCellId)
    const admission = await cellAdmissionStates(transaction)
    if (
      !target ||
      integer(target, 'enabled') !== 1 ||
      !['general', 'migration-only'].includes(admission.get(targetCellId) ?? '')
    ) {
      return false
    }
    const targetRuntime = (
      await transaction.queryLocked(`SELECT * FROM relay_cell_runtime WHERE cell_id = ?`, [
        targetCellId
      ])
    )[0]
    if (
      !targetRuntime ||
      integer(targetRuntime, 'ready') !== 1 ||
      integer(targetRuntime, 'last_heartbeat_at') <= now - context.heartbeatTtlMs
    ) {
      return false
    }
    const targetActive = leases.some(
      (lease) =>
        text(lease, 'cell_id') === targetCellId &&
        text(lease, 'activity_kind') === 'control' &&
        !text(lease, 'activity_id').startsWith('control-pending:') &&
        integer(lease, 'expires_at') > now &&
        integer(lease, 'updated_at') >= integer(targetRuntime, 'started_at')
    )
    if (!targetActive) {
      return false
    }
    const migrationLease = activityLeaseById(leases, migrationActivityId(assignmentEpoch))
    if (migrationLease) {
      await removeActivityLease(context, transaction, identity, migrationLease, now)
    }
    await transaction.query(
      `UPDATE relay_assignment_migrations SET completed_at = ?, updated_at = ?
         WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
      [now, now, identity.userId, identity.relayHostId, assignmentEpoch]
    )
    await transaction.query(
      `UPDATE relay_region_rehome_attempts SET completed_at = ?, updated_at = ?
         WHERE attempt_id = ?`,
      [now, now, text(attempt, 'attempt_id')]
    )
    return true
  })
}

// Repair only counter skew from locked leases; shape/topology failures must still throw. reconcileReservationAccounting opens its own transaction, so cannot replace this in-sweep repair.
async function repairAssignmentActivityCounts(
  transaction: RelayDatabase,
  identity: AssignmentIdentity,
  attemptId: string,
  assignment: SqlRow,
  leases: SqlRow[],
  migrationRow: SqlRow
): Promise<void> {
  try {
    assertAssignmentActivityAccounting(assignment, leases, migrationRow)
    return
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'migration_activity_accounting_mismatch') {
      throw error
    }
  }
  const counts = activityCounts(leases)
  await transaction.query(
    `UPDATE relay_assignments SET reserved_controls = ?, reserved_splices = ?,
         reserved_invites = ?, pending_installs = ?, pending_confirmations = ?,
         migration_leases = ?
       WHERE user_id = ? AND relay_host_id = ?`,
    [
      counts.control,
      counts.splice,
      counts.invite,
      counts.install,
      counts.confirmation,
      counts.migration,
      identity.userId,
      identity.relayHostId
    ]
  )
  const repaired = await assignmentRow(transaction, identity)
  if (!repaired) {
    throw new Error('regional_rehome_assignment_mismatch')
  }
  assertAssignmentActivityAccounting(repaired, leases, migrationRow)
  noteRegionalRehomeActivityCountsRepaired(attemptId)
}

// The attempt id is the only field: counts would say which host holds what.
function noteRegionalRehomeActivityCountsRepaired(attemptId: string): void {
  console.warn(
    JSON.stringify({
      event: 'orca_relay_regional_rehome_activity_counts_repaired',
      attemptId
    })
  )
}

export async function reapRegionalRehomeAttempts(context: AssignmentStoreContext): Promise<number> {
  const now = context.now()
  const completed = await context.database.query(
    `UPDATE relay_region_rehome_attempts
       SET completed_at = COALESCE(completed_at, ?), updated_at = ?
       WHERE completed_at IS NULL AND aborted_at IS NULL
         AND EXISTS (
           SELECT 1 FROM relay_assignment_migrations migration
           WHERE migration.user_id = relay_region_rehome_attempts.user_id
             AND migration.relay_host_id = relay_region_rehome_attempts.relay_host_id
             AND migration.assignment_epoch = relay_region_rehome_attempts.assignment_epoch
             AND migration.completed_at IS NOT NULL
         )`,
    [now, now]
  )
  const aborted = await context.database.query(
    `UPDATE relay_region_rehome_attempts
       SET aborted_at = COALESCE(aborted_at, ?), updated_at = ?
       WHERE completed_at IS NULL AND aborted_at IS NULL
         AND EXISTS (
           SELECT 1 FROM relay_assignment_migrations migration
           WHERE migration.user_id = relay_region_rehome_attempts.user_id
             AND migration.relay_host_id = relay_region_rehome_attempts.relay_host_id
             AND migration.assignment_epoch = relay_region_rehome_attempts.assignment_epoch
             AND migration.aborted_at IS NOT NULL
         )`,
    [now, now]
  )
  if (integer(aborted[0]!, 'changes') > 0) {
    await disableRegionalRehomeControl(context)
  }
  return integer(completed[0]!, 'changes') + integer(aborted[0]!, 'changes')
}
