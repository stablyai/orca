import { ASSIGNMENT_LIMITS } from '@orca-cloud/relay-contract/assignment-invariants'
import {
  ACTIVITY_REQUEST_UNITS,
  activityKind,
  migrationActivityId,
  pendingControlActivityId
} from '../activity/activity-lease-rows.js'
import { removeActivityLease } from '../activity/activity-lease-writes.js'
import { adjustCellReservation } from '../activity/cell-reservation-units.js'
import { releaseSupersededControlConnectionReservations } from '../activity/control-connection-reservations.js'
import { reconcileReservationAccounting } from '../activity/reservation-accounting.js'
import {
  assignmentRow,
  lockAssignmentActivities,
  lockCellInventory,
  lockControlConnectionReservations
} from '../assignment-locks.js'
import { integer, optionalInteger, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { AssignmentIdentity } from '../assignment-types.js'
import {
  type RegisteredEvacuationSupersessionInput,
  supersedeRegisteredEvacuation
} from './evacuation-supersession.js'
import {
  assertAssignmentActivityAccounting,
  assertAssignmentActivityCounts,
  assertCurrentMigrationAssignment,
  assertMigrationPair,
  assertMigrationRecoveryMetadata
} from './migration-checks.js'
import { requireCellFence } from '../../cell/fences/cell-fences.js'

export async function supersedeRegisteredCellEvacuations(
  context: AssignmentStoreContext,
  sourceCellId: string,
  currentTargetCellId: string,
  replacementTargetCellId: string,
  limit: number
): Promise<number> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new Error('invalid_evacuation_limit')
  }
  const rows = await context.database.query(
    `SELECT user_id, relay_host_id, assignment_epoch
       FROM relay_assignment_migrations
       WHERE source_cell_id = ? AND target_cell_id = ?
         AND target_registered_at IS NOT NULL
         AND completed_at IS NULL AND aborted_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM relay_assignment_migrations earlier
           WHERE earlier.user_id = relay_assignment_migrations.user_id
             AND earlier.relay_host_id = relay_assignment_migrations.relay_host_id
             AND earlier.source_cell_id = relay_assignment_migrations.source_cell_id
             AND earlier.target_cell_id = relay_assignment_migrations.target_cell_id
             AND earlier.target_registered_at IS NOT NULL
             AND earlier.completed_at IS NULL AND earlier.aborted_at IS NULL
             AND earlier.assignment_epoch < relay_assignment_migrations.assignment_epoch
         )
       ORDER BY user_id, relay_host_id, assignment_epoch
       LIMIT ?`,
    [sourceCellId, currentTargetCellId, limit]
  )
  let superseded = 0
  let reconciledAccounting = false
  for (const row of rows) {
    const identity = {
      userId: text(row, 'user_id'),
      relayHostId: text(row, 'relay_host_id')
    }
    const input = {
      assignmentEpoch: integer(row, 'assignment_epoch'),
      sourceCellId,
      currentTargetCellId,
      replacementTargetCellId
    }
    const prepared = await prepareRegisteredCellSupersession(context, identity, input)
    if (prepared.retired) {
      input.assignmentEpoch = integer(row, 'assignment_epoch')
      await supersedeRegisteredEvacuation(context, identity, input)
      superseded++
      continue
    }
    input.assignmentEpoch = prepared.assignmentEpoch
    try {
      await supersedeRegisteredEvacuation(context, identity, input)
    } catch (error) {
      if (error instanceof Error && error.message === 'migration_activity_topology_mismatch') {
        const preservedActivityCellIds = await additionalActivityCellIds(
          context,
          identity,
          sourceCellId,
          currentTargetCellId
        )
        if (
          preservedActivityCellIds.length === 0 ||
          preservedActivityCellIds.includes(replacementTargetCellId)
        ) {
          throw error
        }
        await reconcileReservationAccounting(context, sourceCellId, currentTargetCellId)
        await reconcileReservationAccounting(context, sourceCellId, replacementTargetCellId)
        for (const cellId of preservedActivityCellIds) {
          await reconcileReservationAccounting(context, sourceCellId, cellId)
        }
        await supersedeRegisteredEvacuation(context, identity, input, preservedActivityCellIds)
        superseded++
        continue
      }
      if (
        reconciledAccounting ||
        !(error instanceof Error) ||
        error.message !== 'migration_cell_reservation_accounting_mismatch'
      ) {
        throw error
      }
      await reconcileReservationAccounting(context, sourceCellId, currentTargetCellId)
      await reconcileReservationAccounting(context, sourceCellId, replacementTargetCellId)
      reconciledAccounting = true
      await supersedeRegisteredEvacuation(context, identity, input)
    }
    superseded++
  }
  return superseded
}

async function prepareRegisteredCellSupersession(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity,
  input: RegisteredEvacuationSupersessionInput
): Promise<{ assignmentEpoch: number; retired: boolean }> {
  const now = context.now()
  return await context.database.transaction(async (transaction) => {
    const assignment = await assignmentRow(transaction, identity)
    const staleMigration = (
      await transaction.queryLocked(
        `SELECT * FROM relay_assignment_migrations
           WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
        [identity.userId, identity.relayHostId, input.assignmentEpoch]
      )
    )[0]
    if (!assignment || !staleMigration) throw new Error('migration_assignment_mismatch')
    assertMigrationPair(staleMigration, input.sourceCellId, input.currentTargetCellId)
    if (
      optionalInteger(staleMigration, 'completed_at') !== undefined ||
      optionalInteger(staleMigration, 'aborted_at') !== undefined
    ) {
      return { assignmentEpoch: integer(assignment, 'assignment_epoch'), retired: true }
    }
    if (optionalInteger(staleMigration, 'target_registered_at') === undefined) {
      throw new Error('migration_not_registered_for_supersession')
    }
    const assignmentEpoch = integer(assignment, 'assignment_epoch')
    if (assignmentEpoch < input.assignmentEpoch) {
      throw new Error('migration_assignment_mismatch')
    }
    const assignmentCellId = text(assignment, 'cell_id')
    if (![input.currentTargetCellId, input.replacementTargetCellId].includes(assignmentCellId)) {
      throw new Error('migration_assignment_mismatch')
    }
    const leases = await lockAssignmentActivities(transaction, identity)
    const staleIncarnation = (
      await transaction.queryLocked(
        `SELECT * FROM relay_assignment_migration_incarnations
           WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
        [identity.userId, identity.relayHostId, input.assignmentEpoch]
      )
    )[0]
    const stalePin = (
      await transaction.queryLocked(
        `SELECT * FROM relay_post_drain_migration_pins
           WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
        [identity.userId, identity.relayHostId, input.assignmentEpoch]
      )
    )[0]
    assertMigrationRecoveryMetadata(staleMigration, staleIncarnation, stalePin)
    const failedRuntime = (
      await transaction.queryLocked(`SELECT * FROM relay_cell_runtime WHERE cell_id = ?`, [
        input.currentTargetCellId
      ])
    )[0]
    await requireCellFence(transaction, input.currentTargetCellId, failedRuntime, now)
    if (
      assignmentEpoch > input.assignmentEpoch &&
      assignmentCellId === input.replacementTargetCellId
    ) {
      const obsoleteActivityIds = new Set([
        pendingControlActivityId(input.assignmentEpoch),
        migrationActivityId(input.assignmentEpoch)
      ])
      const obsoleteLeases = leases.filter((lease) =>
        obsoleteActivityIds.has(text(lease, 'activity_id'))
      )
      assertAssignmentActivityCounts(
        assignment,
        leases,
        leases.filter((lease) => activityKind(lease) === 'migration').length
      )
      for (const lease of obsoleteLeases) {
        const kind = activityKind(lease)
        const expectedUnits =
          kind === 'migration'
            ? integer(staleMigration, 'source_request_units')
            : ACTIVITY_REQUEST_UNITS.control
        if (
          text(lease, 'cell_id') !== input.currentTargetCellId ||
          !['control', 'migration'].includes(kind) ||
          integer(lease, 'request_units') !== expectedUnits
        ) {
          throw new Error('migration_activity_topology_mismatch')
        }
      }
      if (obsoleteLeases.length > 0) {
        await lockControlConnectionReservations(transaction, identity)
        await lockCellInventory(transaction, 'request')
      }
      for (const lease of obsoleteLeases) {
        await removeActivityLease(context, transaction, identity, lease, now)
      }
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
      return { assignmentEpoch, retired: true }
    }
    let migrationRow = staleMigration
    if (assignmentEpoch > input.assignmentEpoch) {
      const existingCurrent = (
        await transaction.queryLocked(
          `SELECT * FROM relay_assignment_migrations
             WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
          [identity.userId, identity.relayHostId, assignmentEpoch]
        )
      )[0]
      if (existingCurrent) {
        assertMigrationPair(existingCurrent, input.sourceCellId, input.currentTargetCellId)
        if (
          optionalInteger(existingCurrent, 'completed_at') !== undefined ||
          optionalInteger(existingCurrent, 'aborted_at') !== undefined ||
          optionalInteger(existingCurrent, 'target_registered_at') === undefined
        ) {
          throw new Error('migration_activity_topology_mismatch')
        }
        assertCurrentMigrationAssignment(assignment, existingCurrent)
        const currentIncarnation = (
          await transaction.queryLocked(
            `SELECT * FROM relay_assignment_migration_incarnations
               WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
            [identity.userId, identity.relayHostId, assignmentEpoch]
          )
        )[0]
        const currentPin = (
          await transaction.queryLocked(
            `SELECT * FROM relay_post_drain_migration_pins
               WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
            [identity.userId, identity.relayHostId, assignmentEpoch]
          )
        )[0]
        assertMigrationRecoveryMetadata(existingCurrent, currentIncarnation, currentPin)
        migrationRow = existingCurrent
      } else {
        if (leases.length !== 0) {
          throw new Error('migration_activity_topology_mismatch')
        }
        assertAssignmentActivityCounts(assignment, leases, 0)
        const currentIncarnations = await transaction.queryLocked(
          `SELECT assignment_epoch FROM relay_assignment_migration_incarnations
             WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
          [identity.userId, identity.relayHostId, assignmentEpoch]
        )
        const currentPins = await transaction.queryLocked(
          `SELECT assignment_epoch FROM relay_post_drain_migration_pins
             WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
          [identity.userId, identity.relayHostId, assignmentEpoch]
        )
        if (currentIncarnations.length > 0 || currentPins.length > 0) {
          throw new Error('migration_activity_topology_mismatch')
        }
        await transaction.query(
          `INSERT INTO relay_assignment_migrations
             (user_id, relay_host_id, source_cell_id, target_cell_id,
              previous_epoch, assignment_epoch, source_request_units,
              target_reserved_units, expires_at, target_registered_at,
              completed_at, aborted_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 0, 1, ?, ?, NULL, NULL, ?, ?)`,
          [
            identity.userId,
            identity.relayHostId,
            input.sourceCellId,
            input.currentTargetCellId,
            input.assignmentEpoch,
            assignmentEpoch,
            now - 1,
            now,
            now,
            now
          ]
        )
        migrationRow = {
          ...staleMigration,
          assignment_epoch: assignmentEpoch,
          previous_epoch: input.assignmentEpoch,
          source_request_units: 0,
          target_reserved_units: 1,
          expires_at: now - 1,
          target_registered_at: now,
          completed_at: null,
          aborted_at: null
        }
        if (staleIncarnation) {
          await transaction.query(
            `INSERT INTO relay_assignment_migration_incarnations
               (user_id, relay_host_id, assignment_epoch,
                source_cell_incarnation, target_cell_incarnation)
               VALUES (?, ?, ?, ?, ?)`,
            [
              identity.userId,
              identity.relayHostId,
              assignmentEpoch,
              text(staleIncarnation, 'source_cell_incarnation'),
              text(staleIncarnation, 'target_cell_incarnation')
            ]
          )
        }
        if (stalePin) {
          await transaction.query(
            `INSERT INTO relay_post_drain_migration_pins
               (user_id, relay_host_id, assignment_epoch, drain_attempt_id,
                source_cell_id, source_cell_incarnation, target_cell_id,
                target_cell_incarnation, source_request_units,
                target_reserved_units, pinned_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?)`,
            [
              identity.userId,
              identity.relayHostId,
              assignmentEpoch,
              text(stalePin, 'drain_attempt_id'),
              input.sourceCellId,
              text(stalePin, 'source_cell_incarnation'),
              input.currentTargetCellId,
              text(stalePin, 'target_cell_incarnation'),
              now
            ]
          )
        }
      }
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
    }
    const migrationLeases = leases.filter((lease) => activityKind(lease) === 'migration')
    if (migrationLeases.length > 0) {
      assertAssignmentActivityAccounting(assignment, leases, migrationRow)
      return { assignmentEpoch, retired: false }
    }
    assertAssignmentActivityCounts(assignment, leases, 0)
    const sourceRequestUnits = integer(migrationRow, 'source_request_units')
    if (
      integer(migrationRow, 'expires_at') > now ||
      sourceRequestUnits < 0 ||
      integer(migrationRow, 'target_reserved_units') !== sourceRequestUnits + 1
    ) {
      throw new Error('migration_activity_lease_shape_mismatch')
    }
    await lockCellInventory(transaction, 'request')
    await adjustCellReservation(context, transaction, input.currentTargetCellId, sourceRequestUnits)
    const expiresAt = now + ASSIGNMENT_LIMITS.migrationLeaseMs
    await transaction.query(
      `INSERT INTO relay_assignment_activity_leases
         (user_id, relay_host_id, activity_id, activity_kind, cell_id,
          request_units, expires_at, updated_at)
         VALUES (?, ?, ?, 'migration', ?, ?, ?, ?)`,
      [
        identity.userId,
        identity.relayHostId,
        migrationActivityId(assignmentEpoch),
        input.currentTargetCellId,
        sourceRequestUnits,
        expiresAt,
        now
      ]
    )
    await transaction.query(
      `UPDATE relay_assignments SET migration_leases = migration_leases + 1,
           lease_expires_at = CASE WHEN lease_expires_at > ? THEN lease_expires_at ELSE ? END,
           last_activity_at = ?
         WHERE user_id = ? AND relay_host_id = ?`,
      [expiresAt, expiresAt, now, identity.userId, identity.relayHostId]
    )
    await transaction.query(
      `UPDATE relay_assignment_migrations SET expires_at = ?, updated_at = ?
         WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
      [expiresAt, now, identity.userId, identity.relayHostId, assignmentEpoch]
    )
    return { assignmentEpoch, retired: false }
  })
}

async function additionalActivityCellIds(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity,
  sourceCellId: string,
  currentTargetCellId: string
): Promise<string[]> {
  const rows = await context.database.query(
    `SELECT DISTINCT cell_id FROM relay_assignment_activity_leases
       WHERE user_id = ? AND relay_host_id = ?
         AND cell_id NOT IN (?, ?)
       ORDER BY cell_id`,
    [identity.userId, identity.relayHostId, sourceCellId, currentTargetCellId]
  )
  return rows.map((row) => text(row, 'cell_id'))
}
