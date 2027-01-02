import type { IdleRegionalRehomeRequest } from '@orca-cloud/relay-contract/idle-regional-rehome'
import { activityUnitsForCell } from '../activity/activity-lease-rows.js'
import {
  assignmentRow,
  lockAssignmentActivities,
  lockControlConnectionReservations
} from '../assignment-locks.js'
import { integer, relayRegion, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { AssignmentIdentity } from '../assignment-types.js'
import { assertAssignmentActivityCounts } from '../migrations/migration-checks.js'
import { pauseRegionalRehomeForSafety } from './regional-rehome-control.js'
import {
  regionalRehomeCellSafetyIsClean,
  regionalRehomeFleetSafetyFailure,
  regionalRehomeFleetSafetyFromInventory
} from './regional-rehome-fleet-safety.js'
import {
  cellUncleanSkip,
  rankRegionalRehomeTargets,
  type RegionalRehomeCandidateSkip
} from './regional-rehome-target.js'
import { type StartedRegionalRehome, writeRegionalRehomeMove } from './regional-rehome-writes.js'
import { cellAdmissionStates } from '../../cell/admission/cell-admission-selector.js'
import type { RelayDatabase, SqlRow } from '../../database/database.js'
import type { RegionalRehomeSafetySnapshot } from '../../observability/relay-runtime-observer.js'

export type RegionalRehomeStartInput = {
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

export async function startRegionalRehomeCandidate(
  context: AssignmentStoreContext,
  transaction: RelayDatabase,
  input: RegionalRehomeStartInput
): Promise<StartedRegionalRehome | null> {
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
  if (!preference || isPreferenceOutdated(preference, input)) {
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
  const inventory = await readRehomeInventory(transaction)
  const { cells, admission, regions, runtimes, capabilities, safetyRows } = inventory
  const source = cells.find((row) => text(row, 'cell_id') === input.sourceCellId)
  const sourceRuntime = runtimes.find((row) => text(row, 'cell_id') === input.sourceCellId)
  const sourceCapability = capabilities.find((row) => text(row, 'cell_id') === input.sourceCellId)
  const sourceSafety = safetyRows.find((row) => text(row, 'cell_id') === input.sourceCellId)
  const fleetSafety = regionalRehomeFleetSafetyFromInventory({
    ...inventory,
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
  const hostCapability = await idleRehomeCapability(
    transaction,
    input,
    sourceRuntime.cell_incarnation
  )
  if (
    !hostCapability ||
    preference.incumbent_region !== regions.get(input.sourceCellId) ||
    Number(hostCapability.generation) !== input.idleRequest.sourceGeneration
  ) {
    input.skips.push({ reason: 'candidate_stale' })
    return null
  }
  if (!hasActiveSourceControl(activityLeases, sourceRuntime, input)) {
    input.skips.push({ reason: 'source_control_inactive', cellId: input.sourceCellId })
    return null
  }
  const targetCandidates = await rankRegionalRehomeTargets(
    context,
    transaction,
    input,
    preferredRegion,
    inventory
  )
  if (!targetCandidates) {
    return null
  }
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
  return await writeRegionalRehomeMove(transaction, input, {
    assignment,
    preferredRegion,
    source,
    sourceRuntime,
    sourceRequestUnits,
    target,
    targetReservedUnits,
    runtimes
  })
}

function isPreferenceOutdated(preference: SqlRow, input: RegionalRehomeStartInput): boolean {
  return (
    integer(preference, 'observed_at') < input.preferenceCutoff ||
    Number(preference.expires_at) <= input.now ||
    preference.outcome !== 'conclusive' ||
    Number(preference.policy_version) !== 1 ||
    Number(preference.assignment_epoch) !== input.assignmentEpoch ||
    !preference.preferred_region ||
    Number(preference.cohort_bucket) >= input.cohortPercent
  )
}

// Unlocked snapshot. It picks the target and feeds the fleet-safety
// heuristic; the target row is locked and re-checked last, in the caller.
async function readRehomeInventory(transaction: RelayDatabase) {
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
  return { cells, admission, regions, runtimes, capabilities, safetyRows }
}

/** The host's newest open control on the source cell that can take an idle move. */
async function idleRehomeCapability(
  transaction: RelayDatabase,
  input: RegionalRehomeStartInput,
  sourceIncarnation: unknown
): Promise<SqlRow | undefined> {
  return (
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
        sourceIncarnation,
        input.now
      ]
    )
  )[0]
}

/** Only a control renewed since the source cell started counts. */
function hasActiveSourceControl(
  activityLeases: readonly SqlRow[],
  sourceRuntime: SqlRow,
  input: RegionalRehomeStartInput
): boolean {
  return activityLeases.some(
    (lease) =>
      text(lease, 'cell_id') === input.sourceCellId &&
      text(lease, 'activity_kind') === 'control' &&
      !text(lease, 'activity_id').startsWith('control-pending:') &&
      integer(lease, 'expires_at') > input.now &&
      integer(lease, 'updated_at') >= integer(sourceRuntime, 'started_at')
  )
}
