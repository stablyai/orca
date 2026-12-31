import { mayNormallyReassign } from '@orca-cloud/relay-contract/assignment-invariants'
import { RELAY_DEFAULT_REGION, type RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import {
  assignmentActivity,
  leaseRequestUnits,
  requestUnits
} from '../activity/activity-lease-rows.js'
import {
  assignmentRowOrBusy,
  type CellInventoryLockMode,
  isDatabaseLockUnavailable,
  lockAssignmentActivities,
  lockCellInventory,
  lockControlConnectionReservations,
  lockGeneralCellInventory
} from '../assignment-locks.js'
import { cellFromRow, type CellRow, integer, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { AssignedRelayAssignment, AssignmentIdentity } from '../assignment-types.js'
import { cellIsLive, cellRegion } from './cell-liveness.js'
import {
  keepLiveIncumbent,
  recordReplacementEvents,
  requireDeadCellFence
} from './incumbent-replacement.js'
import { leastLoadedCell } from './least-loaded-cell.js'
import {
  assignmentStrandedOnUnservedCell,
  incumbentCellIsolatedForRoll,
  isolatedCellRestartedSinceRoll,
  isolatedIncumbentMayMove,
  readPinnedCellId
} from './pinned-cell-admission.js'
import {
  AssignmentCapacityExhausted,
  AssignmentInventoryLockUnavailable,
  type AssignmentInventoryScope,
  AssignmentInventoryScopeChanged,
  AssignmentIsolatedTierExhausted,
  AssignmentRegionFull,
  type IsolatedReplacementTier,
  lockIsolatedReplacementCells,
  type RetriedAssignmentInventoryScope
} from './placement-inventory-scope.js'
import { writePlacement } from './placement-writes.js'
import { recordRegionPreference } from './region-preferences.js'
import { cellAdmissionStates } from '../../cell/admission/cell-admission-selector.js'
import type { DeadCellVerdict } from '../../cell/seats/cell-poll-reachability.js'
import type { RelayDatabase } from '../../database/database.js'

type AssignmentAttempt = {
  context: AssignmentStoreContext
  identity: AssignmentIdentity
  inventoryScope: AssignmentInventoryScope
  lockMode: CellInventoryLockMode
  preferredRegion?: RelayRegion
  placementRegion?: RelayRegion
  epochFloor?: number
  hostRequested?: boolean
  // Refuse to spill out of placementRegion: AssignmentRegionFull instead.
  keepRegion?: boolean
}

export async function assignOnce({
  context,
  identity,
  inventoryScope,
  lockMode,
  preferredRegion,
  placementRegion = preferredRegion ?? RELAY_DEFAULT_REGION,
  epochFloor = 0,
  hostRequested = false,
  keepRegion = false
}: AssignmentAttempt): Promise<AssignedRelayAssignment> {
  const now = context.now()
  // An isolated retry takes its tier's rows before anything reassigns this,
  // so a lock timeout there must retry the same tier, not fall to 'all'.
  let retryScope: RetriedAssignmentInventoryScope =
    inventoryScope === 'none' ? 'general' : inventoryScope
  await context.reserveModes.reserveModeCells()
  // Return events out of the transaction; stdout cannot roll back failed/retried placements and would inflate canary move counts.
  const outcome = await context.database
    .transaction(async (transaction) => {
      const events: string[] = []
      // The retry paths below open with the inventory, so this path takes its
      // host rows before any of them rather than where the others do.
      await lockControlConnectionReservations(transaction, identity, lockMode)
      const isolatedTier: IsolatedReplacementTier =
        inventoryScope === 'isolated-other-regions' ? 'other-regions' : 'same-region'
      const isolatedScope =
        inventoryScope === 'isolated' || inventoryScope === 'isolated-other-regions'
      const isolatedRetrySource = isolatedScope
        ? await readPinnedCellId(transaction, identity)
        : undefined
      let lockedCells =
        inventoryScope === 'all'
          ? await lockCellInventory(transaction, lockMode)
          : inventoryScope === 'general'
            ? await lockGeneralCellInventory(transaction, lockMode)
            : isolatedScope
              ? await lockIsolatedReplacementCells(
                  transaction,
                  isolatedRetrySource,
                  isolatedTier,
                  lockMode
                )
              : undefined
      const existing = await assignmentRowOrBusy(transaction, identity)
      // Dormant hosts hold no units and need only target locks. Live reserve cells keep activity in memory, so empty rows prove dormancy only once dead.
      const dormant =
        !existing ||
        (mayNormallyReassign(assignmentActivity(existing), now) &&
          !(await context.reserveModes.liveReserveCell(
            text(existing, 'cell_id'),
            transaction,
            now
          )))
      retryScope = dormant ? 'general' : isolatedScope ? inventoryScope : 'all'
      if (
        (inventoryScope === 'general' && !dormant) ||
        (isolatedScope &&
          (!existing || dormant || text(existing, 'cell_id') !== isolatedRetrySource))
      ) {
        throw new AssignmentInventoryScopeChanged()
      }
      const activityLeases = await lockAssignmentActivities(transaction, identity, true)
      await recordRegionPreference(transaction, identity, preferredRegion, now)
      let forcedDeadReassignment = false
      let connectionHeadroomReassignment = false
      let strandedReassignment = false
      let isolatedIncumbent: CellRow | undefined
      let isolatedTarget: CellRow | undefined
      let deadReserveSource: { cell: CellRow; verdict: DeadCellVerdict } | undefined
      // Skipping source lock requires no units unbacked by leases; lower drifted counters are rebuilt from retained leases below.
      let sourceRowSkipped = false
      if (existing && !dormant && inventoryScope !== 'all') {
        // Unlocked on purpose: this only chooses which rows to lock. A restore
        // racing it lets one host move off a cell that no longer needed it.
        if (
          requestUnits(existing) <= leaseRequestUnits(activityLeases) &&
          (await isolatedIncumbentMayMove(context, transaction, identity, existing, now))
        ) {
          const source = await unlockedCell(transaction, text(existing, 'cell_id'))
          retryScope = isolatedTier === 'same-region' ? 'isolated' : 'isolated-other-regions'
          lockedCells ??= await lockIsolatedReplacementCells(
            transaction,
            source.cellId,
            isolatedTier,
            'nowait'
          )
          isolatedTarget =
            (await leastLoadedCell(
              context,
              transaction,
              lockedCells,
              source.region,
              isolatedTier === 'same-region' ? 'require' : 'prefer'
            )) ?? undefined
          // Same region full: try the other regions. All full: decide under the
          // all-rows lock, which keeps the pin as before.
          if (!isolatedTarget) {
            if (isolatedTier === 'same-region') {
              throw new AssignmentIsolatedTierExhausted(source)
            }
            throw new AssignmentInventoryScopeChanged()
          }
          isolatedIncumbent = source
          sourceRowSkipped = true
        } else if (isolatedScope) {
          throw new AssignmentInventoryScopeChanged()
        }
      }
      if (existing && !dormant && !sourceRowSkipped) {
        lockedCells ??= await lockCellInventory(transaction, 'nowait')
        const admission = await cellAdmissionStates(transaction)
        const currentRow = lockedCells.find(
          (row) => text(row, 'cell_id') === text(existing, 'cell_id')
        )
        if (!currentRow) {
          throw new Error('assigned_cell_missing')
        }
        const current = cellFromRow(
          currentRow,
          await cellRegion(transaction, text(existing, 'cell_id'))
        )
        // Live existing-only cells rejecting attaches cannot re-pin hosts; dead-cell fencing does not apply to this C3 posture.
        strandedReassignment = await assignmentStrandedOnUnservedCell(
          context,
          transaction,
          identity,
          existing,
          now
        )
        const currentIsLive =
          strandedReassignment ||
          !context.requireLiveCells ||
          (await cellIsLive(context, transaction, current.cellId, now))
        // Drain headroom must not retain an isolated pin; unreachable cells need fencing unless a post-roll restart proves old sockets gone.
        if (
          !strandedReassignment &&
          (await incumbentCellIsolatedForRoll(transaction, identity, existing, now, admission)) &&
          (currentIsLive ||
            (await isolatedCellRestartedSinceRoll(context, transaction, current.cellId, now)))
        ) {
          isolatedTarget =
            (await leastLoadedCell(context, transaction, lockedCells, current.region, 'require')) ??
            undefined
          if (isolatedTarget) {
            isolatedIncumbent = current
          } else {
            // Keep the pin: the host retries its own cell. The narrowed path
            // has already tried every region, or declined because the host
            // holds units no lease backs; the reason string is a log contract.
            events.push(
              JSON.stringify({
                event: 'orca_relay_sticky_replacement_deferred',
                reason: 'no_same_region_headroom',
                cellId: current.cellId,
                region: current.region
              })
            )
          }
        }
        if (!strandedReassignment && !isolatedIncumbent && currentIsLive) {
          const kept = await keepLiveIncumbent(context, transaction, identity, {
            existing,
            current,
            activityLeases,
            admission,
            now
          })
          if (kept) {
            return { assignment: kept, events }
          }
          connectionHeadroomReassignment = true
        }
        // Live isolated cells verify epochs (4409); a post-roll process restart proves the old sockets gone.
        // Without either proof, the dead-cell path still requires fencing.
        if (!strandedReassignment && !connectionHeadroomReassignment && !isolatedIncumbent) {
          deadReserveSource = await requireDeadCellFence(
            context,
            transaction,
            identity,
            existing,
            current,
            hostRequested,
            now
          )
          forcedDeadReassignment = true
        }
      }

      // Only a host with no assignment or a dormant one reaches here unlocked.
      lockedCells ??= await lockGeneralCellInventory(transaction, 'nowait')
      // The isolated target was chosen under the same inventory lock, with
      // region required rather than preferred; re-picking here would reopen the
      // cross-region spill it exists to refuse.
      const target =
        isolatedTarget ??
        (await leastLoadedCell(
          context,
          transaction,
          lockedCells,
          placementRegion,
          keepRegion ? 'require' : 'prefer'
        ))
      if (!target) {
        throw keepRegion
          ? new AssignmentRegionFull()
          : new AssignmentCapacityExhausted(existing ? integer(existing, 'assignment_epoch') : 0)
      }
      recordReplacementEvents(events, target, deadReserveSource, isolatedIncumbent)
      // Freed leases charge their own cells; retained leases count until release/expiry. Only unbacked units charge the old cell, whose row must then be locked.
      const deletesLeases = forcedDeadReassignment || strandedReassignment
      const { assignmentEpoch, leaseExpiresAt } = await writePlacement(
        context,
        transaction,
        identity,
        {
          existing,
          activityLeases,
          deletesLeases,
          target,
          epochFloor,
          now
        }
      )
      return {
        assignment: {
          ...identity,
          ...target,
          assignmentEpoch,
          leaseExpiresAt,
          placed: true as const
        },
        events
      }
    })
    .catch((error: unknown) => {
      if (isDatabaseLockUnavailable(error)) {
        throw new AssignmentInventoryLockUnavailable(retryScope)
      }
      throw error
    })
  for (const event of outcome.events) {
    console.warn(event)
  }
  return outcome.assignment
}

async function unlockedCell(database: RelayDatabase, cellId: string): Promise<CellRow> {
  const row = (await database.query(`SELECT * FROM relay_cells WHERE cell_id = ?`, [cellId]))[0]
  if (!row) {
    throw new Error('assigned_cell_missing')
  }
  return cellFromRow(row, await cellRegion(database, cellId))
}
