import { RELAY_ADMISSION_BUDGETS } from '@orca-cloud/relay-contract/admission-budgets'
import { ASSIGNMENT_LIMITS } from '@orca-cloud/relay-contract/assignment-invariants'
import type { IdleRegionalRehomeRequest } from '@orca-cloud/relay-contract/idle-regional-rehome'
import type { RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import {
  activityUnitsForCell,
  migrationActivityId,
  pendingControlActivityId
} from '../activity/activity-lease-rows.js'
import { insertControlConnectionReservation } from '../activity/control-connection-reservations.js'
import {
  assignmentRow,
  isDatabaseLockUnavailable,
  lockAssignmentActivities,
  lockControlConnectionReservations
} from '../assignment-locks.js'
import { integer, relayRegion, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { AssignmentIdentity } from '../assignment-types.js'
import { assertAssignmentActivityCounts } from '../migrations/migration-checks.js'
import { connectionHeadroomByCell } from '../placement/cell-connection-headroom.js'
import { pauseRegionalRehomeForSafety } from './regional-rehome-control.js'
import {
  regionalRehomeCellSafetyIsClean,
  regionalRehomeFleetSafetyFailure,
  regionalRehomeFleetSafetyFromInventory
} from './regional-rehome-fleet-safety.js'
import { cellAdmissionStates } from '../../cell/admission/cell-admission-selector.js'
import { EFFECTIVE_HARD_CAP_SQL } from '../../cell/admission/cell-connection-cap.js'
import type { RelayDatabase, SqlRow } from '../../database/database.js'
import type { RegionalRehomeSafetySnapshot } from '../../observability/relay-observability.js'

type RegionalRehomeAttempt = AssignmentIdentity & {
  attemptId: string
  preferredRegion: RelayRegion
  sourceCellId: string
  sourceCellUrl: string
  sourceCellIncarnation: string
  targetCellId: string
  targetCellIncarnation: string
  previousEpoch: number
  assignmentEpoch: number
  drainGraceMs: number
  sendAttempts: number
}

// Disabled, not general, full, or gone (target-not-admitting), or locked by
// another writer such as an admission change (target-row-busy).
export type RegionalRehomeTargetDeferral = 'target-not-admitting' | 'target-row-busy'

// Log skips to distinguish them from idle; only cell IDs/counters, never free-form errors.
type RegionalRehomeCandidateSkip = {
  reason:
    | 'candidate_stale'
    | 'host_cooldown'
    | 'source_ineligible'
    | 'source_unclean'
    | 'source_control_inactive'
    | 'target_unclean'
    | 'no_eligible_target'
    | 'no_target_headroom'
  cellId?: string
  sqlFailures?: number
  reconnects?: number
}

export async function startRegionalRehomeCandidate(
  context: AssignmentStoreContext,
  transaction: RelayDatabase,
  input: {
    identity: AssignmentIdentity
    sourceCellId: string
    assignmentEpoch: number
    preferenceCutoff: number
    cooldownCutoff: number
    drainGraceMs: number
    processSafety: RegionalRehomeSafetySnapshot
    worker: SqlRow
    now: number
    skips: RegionalRehomeCandidateSkip[]
    idleRequest: IdleRegionalRehomeRequest
    cohortPercent: number
    onSafetyDisabled: (event: Record<string, string | number> | null) => void
  }
): Promise<(Omit<RegionalRehomeAttempt, 'sendAttempts'> & { targetReservedUnits: number }) | null> {
  const assignment = await assignmentRow(transaction, input.identity)
  if (
    !assignment ||
    text(assignment, 'cell_id') !== input.sourceCellId ||
    integer(assignment, 'assignment_epoch') !== input.assignmentEpoch
  ) {
    input.skips.push({ reason: 'candidate_stale' })
    return null
  }
  const preference = (
    await transaction.queryLocked(
      `SELECT * FROM relay_region_decisions
         WHERE user_id = ? AND relay_host_id = ?`,
      [input.identity.userId, input.identity.relayHostId]
    )
  )[0]
  if (
    !preference ||
    integer(preference, 'observed_at') < input.preferenceCutoff ||
    Number(preference.expires_at) <= input.now ||
    preference.outcome !== 'conclusive' ||
    Number(preference.policy_version) !== 1 ||
    Number(preference.assignment_epoch) !== input.assignmentEpoch ||
    !preference.preferred_region ||
    Number(preference.cohort_bucket) >= input.cohortPercent
  ) {
    input.skips.push({ reason: 'candidate_stale' })
    return null
  }
  const preferredRegion = relayRegion(preference, 'preferred_region')
  const activeMigration = await transaction.queryLocked(
    `SELECT assignment_epoch FROM relay_assignment_migrations
       WHERE user_id = ? AND relay_host_id = ?
         AND completed_at IS NULL AND aborted_at IS NULL`,
    [input.identity.userId, input.identity.relayHostId]
  )
  if (activeMigration.length > 0) {
    input.skips.push({ reason: 'candidate_stale' })
    return null
  }
  // Re-read under the claim: an attempt committed between the scan and here
  // would otherwise start a second move for the same host.
  const recentAttempt = await transaction.query(
    `SELECT 1 FROM relay_region_rehome_attempts
       WHERE user_id = ? AND relay_host_id = ? AND created_at > ?
       LIMIT 1`,
    [input.identity.userId, input.identity.relayHostId, input.cooldownCutoff]
  )
  if (recentAttempt.length > 0) {
    input.skips.push({ reason: 'host_cooldown' })
    return null
  }
  const activityLeases = await lockAssignmentActivities(transaction, input.identity)
  assertAssignmentActivityCounts(assignment, activityLeases, 0)
  await lockControlConnectionReservations(transaction, input.identity, 'nowait')
  // Unlocked snapshot. It picks the target and feeds the fleet-safety
  // heuristic; the target row is locked and re-checked last, in the caller.
  const cells = await transaction.query(`SELECT * FROM relay_cells ORDER BY cell_id ASC`)
  const admission = await cellAdmissionStates(transaction)
  const regions = new Map(
    (await transaction.query(`SELECT cell_id, region FROM relay_cell_regions`)).map((row) => [
      text(row, 'cell_id'),
      relayRegion(row, 'region')
    ])
  )
  const runtimes = await transaction.query(`SELECT * FROM relay_cell_runtime ORDER BY cell_id`)
  const capabilities = await transaction.query(
    `SELECT * FROM relay_cell_capabilities ORDER BY cell_id`
  )
  const safetyRows = await transaction.query(
    `SELECT * FROM relay_cell_rehome_safety ORDER BY cell_id`
  )
  const source = cells.find((row) => text(row, 'cell_id') === input.sourceCellId)
  const sourceRuntime = runtimes.find((row) => text(row, 'cell_id') === input.sourceCellId)
  const sourceCapability = capabilities.find((row) => text(row, 'cell_id') === input.sourceCellId)
  const sourceSafety = safetyRows.find((row) => text(row, 'cell_id') === input.sourceCellId)
  const fleetSafety = regionalRehomeFleetSafetyFromInventory({
    cells,
    admission,
    regions,
    runtimes,
    capabilities,
    safetyRows,
    now: input.now,
    heartbeatTtlMs: context.heartbeatTtlMs
  })
  const safetyFailure = regionalRehomeFleetSafetyFailure(
    input.processSafety,
    fleetSafety,
    input.now
  )
  if (safetyFailure) {
    // A sql spike alone is usually one DB stall: pause this claim and leave
    // the latch to the director's sustained-breach check.
    input.onSafetyDisabled(
      safetyFailure === 'sql_failures'
        ? null
        : await pauseRegionalRehomeForSafety(
            transaction,
            input.worker,
            input.now,
            safetyFailure,
            fleetSafety
          )
    )
    return null
  }
  // The preference read under lock can now agree with the cell the host is
  // already on: nothing to move, in either direction.
  if (regions.get(input.sourceCellId) === preferredRegion) {
    input.skips.push({ reason: 'candidate_stale' })
    return null
  }
  if (
    !source ||
    integer(source, 'enabled') !== 1 ||
    admission.get(input.sourceCellId) !== 'general' ||
    regions.get(input.sourceCellId) === undefined ||
    !sourceRuntime ||
    integer(sourceRuntime, 'ready') !== 1 ||
    integer(sourceRuntime, 'last_heartbeat_at') <= input.now - context.heartbeatTtlMs ||
    !sourceCapability ||
    text(sourceCapability, 'cell_incarnation') !== text(sourceRuntime, 'cell_incarnation') ||
    integer(sourceCapability, 'regional_rehome_protocol') < 3 ||
    sourceRuntime.cell_incarnation !== input.idleRequest.sourceCellIncarnation
  ) {
    input.skips.push({ reason: 'source_ineligible', cellId: input.sourceCellId })
    return null
  }
  if (!regionalRehomeCellSafetyIsClean(sourceSafety, sourceRuntime, input.now)) {
    input.skips.push(cellUncleanSkip('source_unclean', input.sourceCellId, sourceSafety))
    return null
  }
  const hostCapability = (
    await transaction.query(
      `SELECT capability.* FROM relay_control_capabilities capability
       JOIN relay_assignment_activity_leases lease
         ON lease.user_id = capability.user_id AND lease.relay_host_id = capability.relay_host_id
        AND lease.activity_id = capability.activity_id
       WHERE capability.user_id = ? AND capability.relay_host_id = ?
         AND capability.cell_id = ? AND capability.assignment_epoch = ?
         AND capability.cell_incarnation = ? AND capability.idle_regional_rehome = 1
         AND lease.expires_at > ? AND lease.activity_kind = 'control'
       ORDER BY capability.generation DESC LIMIT 1`,
      [
        input.identity.userId,
        input.identity.relayHostId,
        input.sourceCellId,
        input.assignmentEpoch,
        sourceRuntime.cell_incarnation,
        input.now
      ]
    )
  )[0]
  if (
    !hostCapability ||
    preference.incumbent_region !== regions.get(input.sourceCellId) ||
    Number(hostCapability.generation) !== input.idleRequest.sourceGeneration
  ) {
    input.skips.push({ reason: 'candidate_stale' })
    return null
  }
  const sourceControlActive = activityLeases.some(
    (lease) =>
      text(lease, 'cell_id') === input.sourceCellId &&
      text(lease, 'activity_kind') === 'control' &&
      !text(lease, 'activity_id').startsWith('control-pending:') &&
      integer(lease, 'expires_at') > input.now &&
      integer(lease, 'updated_at') >= integer(sourceRuntime, 'started_at')
  )
  if (!sourceControlActive) {
    input.skips.push({ reason: 'source_control_inactive', cellId: input.sourceCellId })
    return null
  }
  const connectionHeadroom = await connectionHeadroomByCell(context, transaction)
  // A target must be drainable too, or the host lands somewhere it can never
  // be rehomed out of again -- the trap this bidirectional move exists to undo.
  const eligibleTargets = cells.filter((row) => {
    const cellId = text(row, 'cell_id')
    const runtime = runtimes.find((candidate) => text(candidate, 'cell_id') === cellId)
    const capability = capabilities.find((candidate) => text(candidate, 'cell_id') === cellId)
    return (
      cellId !== input.sourceCellId &&
      integer(row, 'enabled') === 1 &&
      admission.get(cellId) === 'general' &&
      regions.get(cellId) === preferredRegion &&
      runtime !== undefined &&
      integer(runtime, 'ready') === 1 &&
      integer(runtime, 'last_heartbeat_at') > input.now - context.heartbeatTtlMs &&
      capability !== undefined &&
      text(capability, 'cell_incarnation') === text(runtime, 'cell_incarnation') &&
      integer(capability, 'regional_rehome_protocol') >= 3 &&
      cellId === input.idleRequest.targetCellId
    )
  })
  const targetIsClean = (row: SqlRow): boolean => {
    const cellId = text(row, 'cell_id')
    return regionalRehomeCellSafetyIsClean(
      safetyRows.find((safety) => text(safety, 'cell_id') === cellId),
      runtimes.find((candidate) => text(candidate, 'cell_id') === cellId)!,
      input.now
    )
  }
  const targetCandidates = eligibleTargets.filter(
    (row) => targetIsClean(row) && connectionHeadroom.get(text(row, 'cell_id')) !== false
  )
  if (targetCandidates.length === 0) {
    const unclean = eligibleTargets.filter((row) => !targetIsClean(row))
    for (const row of unclean) {
      const cellId = text(row, 'cell_id')
      input.skips.push(
        cellUncleanSkip(
          'target_unclean',
          cellId,
          safetyRows.find((safety) => text(safety, 'cell_id') === cellId)
        )
      )
    }
    if (unclean.length === 0) {
      input.skips.push({
        reason: eligibleTargets.length === 0 ? 'no_eligible_target' : 'no_target_headroom'
      })
    }
    return null
  }
  targetCandidates.sort((left, right) => {
    const leftRuntime = runtimes.find(
      (runtime) => text(runtime, 'cell_id') === text(left, 'cell_id')
    )!
    const rightRuntime = runtimes.find(
      (runtime) => text(runtime, 'cell_id') === text(right, 'cell_id')
    )!
    const leftLoad =
      (integer(left, 'reserved_requests') + integer(leftRuntime, 'observed_requests')) /
      integer(left, 'capacity_requests')
    const rightLoad =
      (integer(right, 'reserved_requests') + integer(rightRuntime, 'observed_requests')) /
      integer(right, 'capacity_requests')
    return leftLoad - rightLoad || text(left, 'cell_id').localeCompare(text(right, 'cell_id'))
  })
  const sourceRequestUnits = activityUnitsForCell(activityLeases, input.sourceCellId)
  const targetReservedUnits = sourceRequestUnits + 1
  const target = targetCandidates.find(
    (row) =>
      integer(row, 'reserved_requests') + targetReservedUnits <= integer(row, 'capacity_requests')
  )
  if (!target) {
    input.skips.push({ reason: 'no_target_headroom' })
    return null
  }
  const targetCellId = text(target, 'cell_id')
  const targetRuntime = runtimes.find((runtime) => text(runtime, 'cell_id') === targetCellId)!
  const previousEpoch = integer(assignment, 'assignment_epoch')
  const assignmentEpoch = previousEpoch + 1
  const expiresAt = input.now + ASSIGNMENT_LIMITS.migrationLeaseMs
  await transaction.query(
    `UPDATE relay_assignments SET cell_id = ?, assignment_epoch = ?,
         reserved_controls = reserved_controls + 1,
         migration_leases = migration_leases + 1,
         lease_expires_at = ?, last_activity_at = ?
       WHERE user_id = ? AND relay_host_id = ?`,
    [
      targetCellId,
      assignmentEpoch,
      expiresAt,
      input.now,
      input.identity.userId,
      input.identity.relayHostId
    ]
  )
  await transaction.query(
    `INSERT INTO relay_assignment_activity_leases
       (user_id, relay_host_id, activity_id, activity_kind, cell_id,
        request_units, expires_at, updated_at)
       VALUES (?, ?, ?, 'control', ?, 1, ?, ?),
              (?, ?, ?, 'migration', ?, ?, ?, ?)`,
    [
      input.identity.userId,
      input.identity.relayHostId,
      pendingControlActivityId(assignmentEpoch),
      targetCellId,
      expiresAt,
      input.now,
      input.identity.userId,
      input.identity.relayHostId,
      migrationActivityId(assignmentEpoch),
      targetCellId,
      sourceRequestUnits,
      expiresAt,
      input.now
    ]
  )
  await insertControlConnectionReservation(
    transaction,
    input.identity,
    targetCellId,
    assignmentEpoch,
    expiresAt,
    input.now
  )
  await transaction.query(
    `INSERT INTO relay_assignment_migrations
       (user_id, relay_host_id, source_cell_id, target_cell_id,
        previous_epoch, assignment_epoch, source_request_units,
        target_reserved_units, expires_at, target_registered_at,
        completed_at, aborted_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
    [
      input.identity.userId,
      input.identity.relayHostId,
      input.sourceCellId,
      targetCellId,
      previousEpoch,
      assignmentEpoch,
      sourceRequestUnits,
      targetReservedUnits,
      expiresAt,
      input.now,
      input.now
    ]
  )
  await transaction.query(
    `INSERT INTO relay_assignment_migration_incarnations
       (user_id, relay_host_id, assignment_epoch, source_cell_incarnation,
        target_cell_incarnation)
       VALUES (?, ?, ?, ?, ?)`,
    [
      input.identity.userId,
      input.identity.relayHostId,
      assignmentEpoch,
      text(sourceRuntime, 'cell_incarnation'),
      text(targetRuntime, 'cell_incarnation')
    ]
  )
  const attemptId = input.idleRequest.attemptId
  await transaction.query(
    `INSERT INTO relay_region_rehome_attempts
       (attempt_id, user_id, relay_host_id, preferred_region,
        source_cell_id, source_cell_incarnation, target_cell_id,
        target_cell_incarnation, previous_epoch, assignment_epoch,
        drain_grace_ms, send_attempts, last_send_attempt_at,
        drain_receipt_at, drain_outcome, completed_at, aborted_at,
        created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL,
         NULL, NULL, NULL, NULL, ?, ?)`,
    [
      attemptId,
      input.identity.userId,
      input.identity.relayHostId,
      preferredRegion,
      input.sourceCellId,
      text(sourceRuntime, 'cell_incarnation'),
      targetCellId,
      text(targetRuntime, 'cell_incarnation'),
      previousEpoch,
      assignmentEpoch,
      input.drainGraceMs,
      input.now,
      input.now
    ]
  )
  await transaction.query(
    `UPDATE relay_region_rehome_attempts SET source_generation = ? WHERE attempt_id = ?`,
    [input.idleRequest.sourceGeneration, attemptId]
  )
  return {
    ...input.identity,
    attemptId,
    preferredRegion,
    sourceCellId: input.sourceCellId,
    sourceCellUrl: text(source, 'cell_url'),
    sourceCellIncarnation: text(sourceRuntime, 'cell_incarnation'),
    targetCellId,
    targetCellIncarnation: text(targetRuntime, 'cell_incarnation'),
    previousEpoch,
    assignmentEpoch,
    drainGraceMs: input.drainGraceMs,
    targetReservedUnits
  }
}

// Last statement locks one target row NOWAIT: host-first ordering must not wait against placement. Recheck enabled/admission/capacity and headroom under locks, including admission flips since snapshot; exclude own reservation by key because insert may add none.
export async function reserveRegionalRehomeTargetRow(
  context: AssignmentStoreContext,
  database: RelayDatabase,
  input: {
    identity: AssignmentIdentity
    assignmentEpoch: number
    cellId: string
    units: number
    now: number
  }
): Promise<'reserved' | RegionalRehomeTargetDeferral> {
  const { identity, cellId, units, now } = input
  const lockClause = database.dialect === 'sqlite' ? '' : 'FOR UPDATE OF cell, admission NOWAIT'
  try {
    const rows = await database.queryLocked(
      `WITH target AS (
           SELECT cell.cell_id FROM relay_cells cell
           JOIN relay_cell_admission admission ON admission.cell_id = cell.cell_id
           WHERE cell.cell_id = ? AND cell.enabled = 1
             AND admission.admission_state = 'general'
           ${lockClause}
         )
         UPDATE relay_cells SET reserved_requests = reserved_requests + ?, updated_at = ?
         WHERE cell_id IN (SELECT cell_id FROM target)
           AND reserved_requests + ? <= capacity_requests
           AND (
             NOT EXISTS (SELECT 1 FROM relay_cell_connection_limits WHERE cell_id = ?)
             OR EXISTS (
               SELECT 1 FROM relay_cell_connection_limits limits
               JOIN relay_cell_connection_snapshots snapshot ON snapshot.cell_id = limits.cell_id
               JOIN relay_cell_runtime runtime ON runtime.cell_id = limits.cell_id
               WHERE limits.cell_id = ?
                 AND snapshot.snapshot_at > ?
                 AND snapshot.cell_incarnation = runtime.cell_incarnation
                 AND snapshot.enforced_connection_units
                   + (SELECT COUNT(*) FROM relay_control_connection_reservations reservation
                      WHERE reservation.cell_id = limits.cell_id
                        AND reservation.state IN ('reserved', 'late-arrival-debt', 'claimed')
                        AND NOT (reservation.user_id = ? AND reservation.relay_host_id = ?
                          AND reservation.assignment_epoch = ?))
                   + limits.unobserved_bound
                   < ${EFFECTIVE_HARD_CAP_SQL} - ?
             )
           )
         RETURNING cell_id`,
      [
        cellId,
        units,
        now,
        units,
        cellId,
        cellId,
        now - context.heartbeatTtlMs,
        identity.userId,
        identity.relayHostId,
        input.assignmentEpoch,
        RELAY_ADMISSION_BUDGETS.reservedHostControls
      ],
      {
        failIfUnavailable: true,
        lockClauseInStatement: true,
        measureHoldMs: true,
        holdSite: 'rehome-target-row'
      }
    )
    return rows.length > 0 ? 'reserved' : 'target-not-admitting'
  } catch (error) {
    if (isDatabaseLockUnavailable(error)) return 'target-row-busy'
    throw error
  }
}

function cellUncleanSkip(
  reason: 'source_unclean' | 'target_unclean',
  cellId: string,
  safety: SqlRow | undefined
): RegionalRehomeCandidateSkip {
  return {
    reason,
    cellId,
    sqlFailures: safety === undefined ? undefined : integer(safety, 'sql_failures'),
    reconnects: safety === undefined ? undefined : integer(safety, 'reconnects')
  }
}
