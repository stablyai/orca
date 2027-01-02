import { activityUnitsForCell } from '../activity/activity-lease-rows.js'
import { removeActivityLease } from '../activity/activity-lease-writes.js'
import { adjustCellReservation } from '../activity/cell-reservation-units.js'
import {
  assignmentRow,
  lockAssignmentActivities,
  lockCellInventory,
  lockControlConnectionReservations,
  withAssignmentLockRetry
} from '../assignment-locks.js'
import { integer, optionalInteger, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { AssignmentIdentity } from '../assignment-types.js'
import {
  assertAssignmentActivityAccounting,
  assertCellReservationAccounting,
  assertCurrentMigrationAssignment,
  assertMigrationPair,
  assignmentMigration,
  type RelayAssignmentMigration
} from './migration-checks.js'
import { writeSupersedingMigration } from './superseding-migration-writes.js'
import { assertCellConnectionHeadroom } from '../placement/cell-connection-headroom.js'
import { requireCellFence } from '../../cell/fences/cell-fences.js'
import type { RelayDatabase, SqlRow } from '../../database/database.js'

export type RegisteredEvacuationSupersessionInput = {
  assignmentEpoch: number
  sourceCellId: string
  currentTargetCellId: string
  replacementTargetCellId: string
}

export async function supersedeRegisteredEvacuation(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity,
  input: RegisteredEvacuationSupersessionInput,
  preservedActivityCellIds: readonly string[] = []
): Promise<RelayAssignmentMigration> {
  if (input.assignmentEpoch >= Number.MAX_SAFE_INTEGER) {
    throw new Error('assignment_epoch_exhausted')
  }
  return await withAssignmentLockRetry(
    async (inventoryFirst) =>
      await supersedeRegisteredEvacuationOnce(
        context,
        identity,
        input,
        inventoryFirst,
        preservedActivityCellIds
      )
  )
}

async function supersedeRegisteredEvacuationOnce(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity,
  input: RegisteredEvacuationSupersessionInput,
  inventoryFirst: boolean,
  preservedActivityCellIds: readonly string[]
): Promise<RelayAssignmentMigration> {
  const now = context.now()
  return await context.database.transaction(async (transaction) => {
    await lockControlConnectionReservations(transaction, identity)
    const lockedCells = inventoryFirst ? await lockCellInventory(transaction, 'request') : undefined
    const assignment = await assignmentRow(transaction, identity, inventoryFirst)
    const existing = (
      await transaction.queryLocked(
        `SELECT * FROM relay_assignment_migrations
           WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
        [identity.userId, identity.relayHostId, input.assignmentEpoch]
      )
    )[0]
    if (!existing) {
      throw new Error('migration_not_found')
    }
    assertMigrationPair(existing, input.sourceCellId, input.currentTargetCellId)
    if (optionalInteger(existing, 'completed_at') !== undefined) {
      throw new Error('migration_already_completed')
    }
    if (optionalInteger(existing, 'aborted_at') !== undefined) {
      return await supersedingMigration(transaction, identity, input)
    }
    if (optionalInteger(existing, 'target_registered_at') === undefined) {
      throw new Error('migration_target_not_registered')
    }
    const existingIncarnation = (
      await transaction.queryLocked(
        `SELECT * FROM relay_assignment_migration_incarnations
           WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
        [identity.userId, identity.relayHostId, input.assignmentEpoch]
      )
    )[0]
    const existingPin = (
      await transaction.queryLocked(
        `SELECT * FROM relay_post_drain_migration_pins
           WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
        [identity.userId, identity.relayHostId, input.assignmentEpoch]
      )
    )[0]
    if (existingPin && !existingIncarnation) {
      throw new Error('drain_migration_source_incarnation_mismatch')
    }
    assertCurrentMigrationAssignment(assignment, existing)
    if (input.currentTargetCellId === input.replacementTargetCellId) {
      throw new Error('target_matches_source')
    }
    const activityLeases = await lockAssignmentActivities(transaction, identity)
    assertAssignmentActivityAccounting(assignment, activityLeases, existing)
    assertActivityTopology(activityLeases, input, preservedActivityCellIds)
    const cells = lockedCells ?? (await lockCellInventory(transaction, 'nowait'))
    assertCellAdmission(cells, input)
    await assertCellReservationAccounting(transaction, cells, [
      input.sourceCellId,
      input.currentTargetCellId,
      input.replacementTargetCellId,
      ...preservedActivityCellIds
    ])
    const runtimeCellIds = [
      input.currentTargetCellId,
      input.replacementTargetCellId,
      ...preservedActivityCellIds
    ]
    const runtimes = await transaction.queryLocked(
      `SELECT * FROM relay_cell_runtime
         WHERE cell_id IN (${runtimeCellIds.map(() => '?').join(', ')})
         ORDER BY cell_id`,
      runtimeCellIds
    )
    const currentRuntime = runtimeOf(runtimes, input.currentTargetCellId)
    const replacementRuntime = runtimeOf(runtimes, input.replacementTargetCellId)
    const freshAfter = now - context.heartbeatTtlMs
    await requireCellFence(transaction, input.currentTargetCellId, currentRuntime, now)
    if (isReady(currentRuntime, freshAfter)) {
      throw new Error('migration_target_still_available')
    }
    if (!isReady(replacementRuntime, freshAfter)) {
      throw new Error('replacement_target_unavailable')
    }
    if (
      preservedActivityCellIds.some((cellId) => !isReady(runtimeOf(runtimes, cellId), freshAfter))
    ) {
      throw new Error('migration_preserved_activity_cell_unavailable')
    }
    await assertCellConnectionHeadroom(context, transaction, input.replacementTargetCellId)
    for (const lease of activityLeases.filter(
      (candidate) => text(candidate, 'cell_id') === input.currentTargetCellId
    )) {
      await removeActivityLease(context, transaction, identity, lease, now)
    }
    const sourceRequestUnits = activityUnitsForCell(activityLeases, input.sourceCellId)
    const targetReservedUnits = sourceRequestUnits + 1
    await adjustCellReservation(
      context,
      transaction,
      input.replacementTargetCellId,
      targetReservedUnits
    )
    return await writeSupersedingMigration(transaction, identity, input, {
      existingIncarnation,
      existingPin,
      replacementRuntime,
      sourceRequestUnits,
      targetReservedUnits,
      now
    })
  })
}

/** The move that already replaced this one, when it has the same source and the wanted target. */
async function supersedingMigration(
  transaction: RelayDatabase,
  identity: AssignmentIdentity,
  input: RegisteredEvacuationSupersessionInput
): Promise<RelayAssignmentMigration> {
  const successor = (
    await transaction.queryLocked(
      `SELECT * FROM relay_assignment_migrations
             WHERE user_id = ? AND relay_host_id = ? AND previous_epoch = ?
               AND source_cell_id = ? AND target_cell_id = ?
             ORDER BY assignment_epoch DESC LIMIT 1`,
      [
        identity.userId,
        identity.relayHostId,
        input.assignmentEpoch,
        input.sourceCellId,
        input.replacementTargetCellId
      ]
    )
  )[0]
  if (!successor) {
    throw new Error('migration_already_superseded')
  }
  return assignmentMigration(identity, successor)
}

/** Besides source and current target, the host is active on exactly the cells the caller named. */
function assertActivityTopology(
  activityLeases: readonly SqlRow[],
  input: RegisteredEvacuationSupersessionInput,
  preservedActivityCellIds: readonly string[]
): void {
  const additionalActivityCellIds = new Set(
    activityLeases
      .map((lease) => text(lease, 'cell_id'))
      .filter((cellId) => ![input.sourceCellId, input.currentTargetCellId].includes(cellId))
  )
  if (
    preservedActivityCellIds.includes(input.replacementTargetCellId) ||
    !matchesExactCellSet(additionalActivityCellIds, preservedActivityCellIds)
  ) {
    throw new Error('migration_activity_topology_mismatch')
  }
}

/** Source and current target are closed to new hosts; the replacement is open. */
function assertCellAdmission(
  cells: readonly SqlRow[],
  input: RegisteredEvacuationSupersessionInput
): void {
  const source = cells.find((cell) => text(cell, 'cell_id') === input.sourceCellId)
  const currentTarget = cells.find((cell) => text(cell, 'cell_id') === input.currentTargetCellId)
  const replacement = cells.find((cell) => text(cell, 'cell_id') === input.replacementTargetCellId)
  if (!source || integer(source, 'enabled') !== 0) {
    throw new Error('migration_source_admission_changed')
  }
  if (!currentTarget || integer(currentTarget, 'enabled') !== 0) {
    throw new Error('migration_target_still_enabled')
  }
  if (!replacement || integer(replacement, 'enabled') !== 1) {
    throw new Error('replacement_target_unavailable')
  }
}

function runtimeOf(runtimes: readonly SqlRow[], cellId: string): SqlRow | undefined {
  return runtimes.find((runtime) => text(runtime, 'cell_id') === cellId)
}

function isReady(runtime: SqlRow | undefined, freshAfter: number): runtime is SqlRow {
  return (
    runtime !== undefined &&
    integer(runtime, 'ready') === 1 &&
    integer(runtime, 'last_heartbeat_at') > freshAfter
  )
}

function matchesExactCellSet(actual: ReadonlySet<string>, expected: readonly string[]): boolean {
  const expectedSet = new Set(expected)
  return (
    expectedSet.size === expected.length &&
    actual.size === expectedSet.size &&
    [...actual].every((cellId) => expectedSet.has(cellId))
  )
}
