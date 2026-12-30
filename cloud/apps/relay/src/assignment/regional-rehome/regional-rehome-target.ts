import { RELAY_ADMISSION_BUDGETS } from '@orca-cloud/relay-contract/admission-budgets'
import type { RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import { isDatabaseLockUnavailable } from '../assignment-locks.js'
import { integer, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { AssignmentIdentity } from '../assignment-types.js'
import { connectionHeadroomByCell } from '../placement/cell-connection-headroom.js'
import { regionalRehomeCellSafetyIsClean } from './regional-rehome-fleet-safety.js'
import type { RegionalRehomeStartInput } from './regional-rehome-start.js'
import { EFFECTIVE_HARD_CAP_SQL } from '../../cell/admission/cell-connection-cap.js'
import type { RelayDatabase, SqlRow } from '../../database/database.js'

// Disabled, not general, full, or gone (target-not-admitting), or locked by
// another writer such as an admission change (target-row-busy).
export type RegionalRehomeTargetDeferral = 'target-not-admitting' | 'target-row-busy'

// Log skips to distinguish them from idle; only cell IDs/counters, never free-form errors.
export type RegionalRehomeCandidateSkip = {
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

// Least loaded first. Null, with the skip recorded, when no target may take the host.
export async function rankRegionalRehomeTargets(
  context: AssignmentStoreContext,
  transaction: RelayDatabase,
  input: Pick<RegionalRehomeStartInput, 'sourceCellId' | 'now' | 'skips' | 'idleRequest'>,
  preferredRegion: RelayRegion,
  fleet: {
    cells: readonly SqlRow[]
    admission: ReadonlyMap<string, string>
    regions: ReadonlyMap<string, RelayRegion>
    runtimes: readonly SqlRow[]
    capabilities: readonly SqlRow[]
    safetyRows: readonly SqlRow[]
  }
): Promise<SqlRow[] | null> {
  const { cells, admission, regions, runtimes, capabilities, safetyRows } = fleet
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
  return targetCandidates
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
    if (isDatabaseLockUnavailable(error)) {
      return 'target-row-busy'
    }
    throw error
  }
}

export function cellUncleanSkip(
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
