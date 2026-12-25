import { ASSIGNMENT_LIMITS } from '@orca-cloud/relay-contract/assignment-invariants'
import {
  activityCounts,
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
import type { AssignmentIdentity } from '../assignment-types.js'
import { assertAssignmentActivityAccounting } from '../migrations/migration-checks.js'
import { cellIsLive } from '../placement/cell-liveness.js'
import {
  REGIONAL_REHOME_ARRIVAL_WINDOW_MS,
  type RegionalRehomeAbortReason
} from './regional-rehome-abort-reason.js'
import { disableRegionalRehomeControl } from './regional-rehome-control.js'
import { cellAdmissionStates } from '../../cell/admission/cell-admission-selector.js'
import type { RelayDatabase, SqlRow } from '../../database/database.js'

const REGIONAL_REHOME_UNREGISTERED_REFRESH_MS = 5 * 60_000
const REGIONAL_REHOME_MAX_REFRESH_MS = 24 * 60 * 60_000
const REGIONAL_REHOME_QUARANTINE_FAILURES = 3
const REGIONAL_REHOME_QUARANTINE_MS = 15 * 60_000
const REGIONAL_REHOME_QUARANTINE_EXCLUSION_LIMIT = 50
const REGIONAL_REHOME_QUARANTINE_MEMORY_LIMIT = 1_000

export class RegionalRehomeSweeps {
  // Quarantine permanent oldest failures out of LIMIT pages so healthy candidates progress; process-local state relearns within ticks after deploy.
  private readonly regionalRehomeCandidateQuarantine = new Map<
    string,
    { failures: number; until: number }
  >()

  constructor(private readonly context: AssignmentStoreContext) {}

  async completeReadyRegionalRehomes(limit = 10): Promise<number> {
    const now = this.context.now()
    const quarantined = this.quarantinedRegionalRehomeAttemptIds(now)
    const exclusion = quarantined.length
      ? ` AND attempt.attempt_id NOT IN (${quarantined.map(() => '?').join(', ')})`
      : ''
    const candidates = await this.context.database.query(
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
          this.context,
          {
            userId: text(candidate, 'user_id'),
            relayHostId: text(candidate, 'relay_host_id')
          },
          integer(candidate, 'assignment_epoch'),
          now
        )
        if (changed) completed++
        this.regionalRehomeCandidateQuarantine.delete(attemptId)
      } catch (error) {
        if (isDatabaseLockUnavailable(error)) {
          inventoryBusy++
          continue
        }
        this.recordRegionalRehomeCandidateFailure('complete', attemptId, now, error)
      }
    }
    warnSweepCellInventoryBusy('complete-ready-regional-rehomes', inventoryBusy)
    return completed
  }

  async refreshRegionalRehomeLeases(limit = 100): Promise<number> {
    const now = this.context.now()
    const quarantined = this.quarantinedRegionalRehomeAttemptIds(now)
    const exclusion = quarantined.length
      ? ` AND attempt_id NOT IN (${quarantined.map(() => '?').join(', ')})`
      : ''
    const candidates = await this.context.database.query(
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
        const changed = await this.context.database.transaction(async (transaction) => {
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
          if (protectedLeases.length === 0) return false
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
        if (changed) refreshed++
        this.regionalRehomeCandidateQuarantine.delete(attemptId)
      } catch (error) {
        if (!isDatabaseLockUnavailable(error))
          this.recordRegionalRehomeCandidateFailure('refresh', attemptId, now, error)
      }
    }
    return refreshed
  }

  // Unarrived hosts with no source activity waste one of eight migration slots; rollback leaves their original durable source for next reconnect.
  async abortUnarrivedRegionalRehomes(limit = 100): Promise<number> {
    return await this.rollBackStalledRegionalRehomes({
      sweep: 'abort-unarrived-regional-rehomes',
      minimumAttemptAgeMs: REGIONAL_REHOME_ARRIVAL_WINDOW_MS,
      abortReason: 'host_not_arrived',
      disableControl: false,
      limit
    })
  }

  // Only this last-resort sweep disables rehoming: surviving a day past dispatch means normal arrival rollback failed.
  async abortExpiredRegionalRehomes(limit = 100): Promise<number> {
    return await this.rollBackStalledRegionalRehomes({
      sweep: 'abort-expired-regional-rehomes',
      minimumAttemptAgeMs: REGIONAL_REHOME_MAX_REFRESH_MS,
      abortReason: 'max_refresh_expired',
      disableControl: true,
      limit
    })
  }

  private async rollBackStalledRegionalRehomes(input: {
    sweep: string
    minimumAttemptAgeMs: number
    abortReason: RegionalRehomeAbortReason
    disableControl: boolean
    limit: number
  }): Promise<number> {
    const now = this.context.now()
    const dispatchedBefore = now - input.minimumAttemptAgeMs
    const quarantined = this.quarantinedRegionalRehomeAttemptIds(now)
    const exclusion = quarantined.length
      ? ` AND attempt_id NOT IN (${quarantined.map(() => '?').join(', ')})`
      : ''
    const candidates = await this.context.database.query(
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
        changed = await this.context.database.transaction(async (transaction) => {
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
          if (activityUnitsForCell(leases, sourceCellId) > 0) return false
          const targetActive = leases.some(
            (lease) =>
              text(lease, 'cell_id') === targetCellId &&
              text(lease, 'activity_kind') === 'control' &&
              !text(lease, 'activity_id').startsWith('control-pending:') &&
              integer(lease, 'expires_at') > now
          )
          if (targetActive) return false
          await lockControlConnectionReservations(transaction, identity, 'nowait')
          const cells = await lockCellInventory(transaction, 'nowait')
          const source = cells.find((cell) => text(cell, 'cell_id') === sourceCellId)
          const admission = await cellAdmissionStates(transaction)
          if (
            !source ||
            integer(source, 'enabled') !== 1 ||
            admission.get(sourceCellId) !== 'general' ||
            !(await cellIsLive(this.context, transaction, sourceCellId, now))
          ) {
            return false
          }
          for (const activityId of [
            pendingControlActivityId(assignmentEpoch),
            migrationActivityId(assignmentEpoch)
          ]) {
            const lease = activityLeaseById(leases, activityId)
            if (lease) await removeActivityLease(this.context, transaction, identity, lease, now)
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
        this.regionalRehomeCandidateQuarantine.delete(attemptId)
      } catch (error) {
        if (isDatabaseLockUnavailable(error)) inventoryBusy++
        else this.recordRegionalRehomeCandidateFailure('abort', attemptId, now, error)
      }
      if (changed) aborted++
    }
    warnSweepCellInventoryBusy(input.sweep, inventoryBusy)
    return aborted
  }

  // Quarantine repeated permanent failures or their oldest rows fill LIMIT pages and starve healthy candidates.
  private recordRegionalRehomeCandidateFailure(
    operation: 'complete' | 'abort' | 'refresh',
    attemptId: string,
    now: number,
    error: unknown
  ): void {
    const entry = this.regionalRehomeCandidateQuarantine.get(attemptId) ?? {
      failures: 0,
      until: 0
    }
    entry.failures++
    if (entry.failures >= REGIONAL_REHOME_QUARANTINE_FAILURES) {
      entry.until = now + REGIONAL_REHOME_QUARANTINE_MS
    }
    this.regionalRehomeCandidateQuarantine.delete(attemptId)
    this.regionalRehomeCandidateQuarantine.set(attemptId, entry)
    if (this.regionalRehomeCandidateQuarantine.size > REGIONAL_REHOME_QUARANTINE_MEMORY_LIMIT) {
      // Evict a non-quarantined entry first: mid-quarantine rows are excluded
      // from the candidate pages and losing one returns it to the page with a
      // reset counter.
      let evict = this.regionalRehomeCandidateQuarantine.keys().next().value!
      for (const [key, candidate] of this.regionalRehomeCandidateQuarantine) {
        if (candidate.until <= now) {
          evict = key
          break
        }
      }
      this.regionalRehomeCandidateQuarantine.delete(evict)
    }
    warnRegionalRehomeCandidateFailure(operation, attemptId, error)
  }

  private quarantinedRegionalRehomeAttemptIds(now: number): string[] {
    const excluded: string[] = []
    for (const [attemptId, entry] of this.regionalRehomeCandidateQuarantine) {
      if (entry.until > now) excluded.push(attemptId)
      if (excluded.length >= REGIONAL_REHOME_QUARANTINE_EXCLUSION_LIMIT) break
    }
    return excluded
  }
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
    if (activityUnitsForCell(leases, sourceCellId) !== 0) return false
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
    if (!targetActive) return false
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
  if (!repaired) throw new Error('regional_rehome_assignment_mismatch')
  assertAssignmentActivityAccounting(repaired, leases, migrationRow)
  noteRegionalRehomeActivityCountsRepaired(attemptId)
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

// Attempt ids are server-minted UUIDs and this codebase's invariant messages
// are snake_case slugs; anything else could carry secrets and logs redacted.
function warnRegionalRehomeCandidateFailure(
  operation: 'complete' | 'abort' | 'refresh',
  attemptId: string,
  error: unknown
): void {
  const message = error instanceof Error ? error.message : ''
  console.warn(
    JSON.stringify({
      event: 'orca_relay_regional_rehome_candidate_failed',
      operation,
      attemptId,
      reason: /^[a-z0-9_]{1,64}$/.test(message) ? message : 'redacted'
    })
  )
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
