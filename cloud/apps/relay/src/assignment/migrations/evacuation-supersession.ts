import { ASSIGNMENT_LIMITS } from '@orca-cloud/relay-contract/assignment-invariants'
import {
  activityUnitsForCell,
  migrationActivityId,
  pendingControlActivityId
} from '../activity/activity-lease-rows.js'
import { removeActivityLease } from '../activity/activity-lease-writes.js'
import { adjustCellReservation } from '../activity/cell-reservation-units.js'
import {
  insertControlConnectionReservation,
  releaseSupersededControlConnectionReservations
} from '../activity/control-connection-reservations.js'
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
import { assertCellConnectionHeadroom } from '../placement/cell-connection-headroom.js'
import { requireCellFence } from '../../cell/fences/cell-fences.js'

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
    if (!existing) throw new Error('migration_not_found')
    assertMigrationPair(existing, input.sourceCellId, input.currentTargetCellId)
    if (optionalInteger(existing, 'completed_at') !== undefined) {
      throw new Error('migration_already_completed')
    }
    if (optionalInteger(existing, 'aborted_at') !== undefined) {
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
      if (!successor) throw new Error('migration_already_superseded')
      return assignmentMigration(identity, successor)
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
    const cells = lockedCells ?? (await lockCellInventory(transaction, 'nowait'))
    const source = cells.find((cell) => text(cell, 'cell_id') === input.sourceCellId)
    const currentTarget = cells.find((cell) => text(cell, 'cell_id') === input.currentTargetCellId)
    const replacement = cells.find(
      (cell) => text(cell, 'cell_id') === input.replacementTargetCellId
    )
    if (!source || integer(source, 'enabled') !== 0) {
      throw new Error('migration_source_admission_changed')
    }
    if (!currentTarget || integer(currentTarget, 'enabled') !== 0) {
      throw new Error('migration_target_still_enabled')
    }
    if (!replacement || integer(replacement, 'enabled') !== 1) {
      throw new Error('replacement_target_unavailable')
    }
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
    const currentRuntime = runtimes.find(
      (runtime) => text(runtime, 'cell_id') === input.currentTargetCellId
    )
    const replacementRuntime = runtimes.find(
      (runtime) => text(runtime, 'cell_id') === input.replacementTargetCellId
    )
    const freshAfter = now - context.heartbeatTtlMs
    await requireCellFence(transaction, input.currentTargetCellId, currentRuntime, now)
    if (
      currentRuntime &&
      integer(currentRuntime, 'ready') === 1 &&
      integer(currentRuntime, 'last_heartbeat_at') > freshAfter
    ) {
      throw new Error('migration_target_still_available')
    }
    if (
      !replacementRuntime ||
      integer(replacementRuntime, 'ready') !== 1 ||
      integer(replacementRuntime, 'last_heartbeat_at') <= freshAfter
    ) {
      throw new Error('replacement_target_unavailable')
    }
    if (
      preservedActivityCellIds.some((cellId) => {
        const runtime = runtimes.find((row) => text(row, 'cell_id') === cellId)
        return (
          !runtime ||
          integer(runtime, 'ready') !== 1 ||
          integer(runtime, 'last_heartbeat_at') <= freshAfter
        )
      })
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
    const assignmentEpoch = input.assignmentEpoch + 1
    const expiresAt = now + ASSIGNMENT_LIMITS.migrationLeaseMs
    await transaction.query(
      `UPDATE relay_assignments SET cell_id = ?, assignment_epoch = ?,
           reserved_controls = reserved_controls + 1,
           migration_leases = migration_leases + 1,
           lease_expires_at = ?, last_activity_at = ?
         WHERE user_id = ? AND relay_host_id = ?`,
      [
        input.replacementTargetCellId,
        assignmentEpoch,
        expiresAt,
        now,
        identity.userId,
        identity.relayHostId
      ]
    )
    await transaction.query(
      `INSERT INTO relay_assignment_activity_leases
         (user_id, relay_host_id, activity_id, activity_kind, cell_id,
          request_units, expires_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        identity.userId,
        identity.relayHostId,
        pendingControlActivityId(assignmentEpoch),
        'control',
        input.replacementTargetCellId,
        1,
        expiresAt,
        now,
        identity.userId,
        identity.relayHostId,
        migrationActivityId(assignmentEpoch),
        'migration',
        input.replacementTargetCellId,
        sourceRequestUnits,
        expiresAt,
        now
      ]
    )
    await insertControlConnectionReservation(
      transaction,
      identity,
      input.replacementTargetCellId,
      assignmentEpoch,
      expiresAt,
      now
    )
    await releaseSupersededControlConnectionReservations(
      transaction,
      identity,
      input.currentTargetCellId,
      input.assignmentEpoch,
      now
    )
    await transaction.query(
      `UPDATE relay_assignment_migrations SET aborted_at = ?, updated_at = ?
         WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
      [now, now, identity.userId, identity.relayHostId, input.assignmentEpoch]
    )
    await transaction.query(
      `INSERT INTO relay_assignment_migrations
         (user_id, relay_host_id, source_cell_id, target_cell_id,
          previous_epoch, assignment_epoch, source_request_units,
          target_reserved_units, expires_at, target_registered_at,
          completed_at, aborted_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
      [
        identity.userId,
        identity.relayHostId,
        input.sourceCellId,
        input.replacementTargetCellId,
        input.assignmentEpoch,
        assignmentEpoch,
        sourceRequestUnits,
        targetReservedUnits,
        expiresAt,
        now,
        now
      ]
    )
    if (existingIncarnation) {
      await transaction.query(
        `INSERT INTO relay_assignment_migration_incarnations
           (user_id, relay_host_id, assignment_epoch, source_cell_incarnation,
            target_cell_incarnation)
           VALUES (?, ?, ?, ?, ?)`,
        [
          identity.userId,
          identity.relayHostId,
          assignmentEpoch,
          text(existingIncarnation, 'source_cell_incarnation'),
          text(replacementRuntime, 'cell_incarnation')
        ]
      )
    }
    if (existingPin) {
      await transaction.query(
        `INSERT INTO relay_post_drain_migration_pins
           (user_id, relay_host_id, assignment_epoch, drain_attempt_id,
            source_cell_id, source_cell_incarnation, target_cell_id,
            target_cell_incarnation, source_request_units, target_reserved_units,
            pinned_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          identity.userId,
          identity.relayHostId,
          assignmentEpoch,
          text(existingPin, 'drain_attempt_id'),
          input.sourceCellId,
          text(existingPin, 'source_cell_incarnation'),
          input.replacementTargetCellId,
          text(replacementRuntime, 'cell_incarnation'),
          sourceRequestUnits,
          targetReservedUnits,
          now
        ]
      )
    }
    return {
      ...identity,
      sourceCellId: input.sourceCellId,
      targetCellId: input.replacementTargetCellId,
      previousEpoch: input.assignmentEpoch,
      assignmentEpoch,
      expiresAt
    }
  })
}

function matchesExactCellSet(actual: ReadonlySet<string>, expected: readonly string[]): boolean {
  const expectedSet = new Set(expected)
  return (
    expectedSet.size === expected.length &&
    actual.size === expectedSet.size &&
    [...actual].every((cellId) => expectedSet.has(cellId))
  )
}
