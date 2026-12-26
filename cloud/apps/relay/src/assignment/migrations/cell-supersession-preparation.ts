import { ASSIGNMENT_LIMITS } from '@orca-cloud/relay-contract/assignment-invariants'
import { activityKind, migrationActivityId } from '../activity/activity-lease-rows.js'
import { adjustCellReservation } from '../activity/cell-reservation-units.js'
import { releaseSupersededControlConnectionReservations } from '../activity/control-connection-reservations.js'
import { assignmentRow, lockAssignmentActivities, lockCellInventory } from '../assignment-locks.js'
import { integer, optionalInteger, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { AssignmentIdentity } from '../assignment-types.js'
import type { RegisteredEvacuationSupersessionInput } from './evacuation-supersession.js'
import {
  assertAssignmentActivityAccounting,
  assertAssignmentActivityCounts,
  assertCurrentMigrationAssignment,
  assertMigrationPair,
  assertMigrationRecoveryMetadata
} from './migration-checks.js'
import { retireSupersededMigration } from './superseding-migration-writes.js'
import { requireCellFence } from '../../cell/fences/cell-fences.js'

export async function prepareRegisteredCellSupersession(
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
    if (!assignment || !staleMigration) {
      throw new Error('migration_assignment_mismatch')
    }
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
      return await retireSupersededMigration(context, transaction, identity, input, {
        assignment,
        assignmentEpoch,
        leases,
        staleMigration,
        now
      })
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
