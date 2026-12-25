import { ASSIGNMENT_LIMITS } from '@orca-cloud/relay-contract/assignment-invariants'
import {
  activityLeaseById,
  migrationActivityId,
  pendingControlActivityId
} from '../activity/activity-lease-rows.js'
import { adjustCellReservation } from '../activity/cell-reservation-units.js'
import {
  refreshPendingControlReservation,
  releaseSupersededControlConnectionReservations
} from '../activity/control-connection-reservations.js'
import { reconcileReservationAccounting } from '../activity/reservation-accounting.js'
import { assignmentRow, lockAssignmentActivities, lockCellInventory } from '../assignment-locks.js'
import { integer, optionalInteger, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import { createDrainMigrationRowLookup } from './drain-migration-row-lookup.js'
import {
  assertAssignmentActivityAccounting,
  assertCurrentMigrationAssignment
} from './migration-checks.js'
import type { RelayDatabase, SqlRow } from '../../database/database.js'

const MAX_DRAIN_ACCOUNTING_REPAIR_ATTEMPTS = 3

export async function refreshDrainMigrationLeases(
  context: AssignmentStoreContext,
  input: {
    cellId: string
    cellIncarnation: string
  }
): Promise<void> {
  await retireObsoleteDrainMigrations(context, input.cellId)
  for (let repairAttempt = 0; ; repairAttempt++) {
    try {
      await refreshDrainMigrationLeasesOnce(context, input)
      return
    } catch (error) {
      if (
        !(error instanceof Error) ||
        error.message !== 'migration_activity_accounting_mismatch' ||
        repairAttempt >= MAX_DRAIN_ACCOUNTING_REPAIR_ATTEMPTS
      ) {
        throw error
      }
      await reconcileDrainMigrationAccounting(context, input.cellId)
    }
  }
}

async function reconcileDrainMigrationAccounting(
  context: AssignmentStoreContext,
  sourceCellId: string
): Promise<void> {
  const activityCells = await context.database.query(
    `SELECT DISTINCT lease.cell_id
       FROM relay_assignment_activity_leases lease
       WHERE EXISTS (
         SELECT 1 FROM relay_assignment_migrations migration
         WHERE migration.user_id = lease.user_id
           AND migration.relay_host_id = lease.relay_host_id
           AND migration.source_cell_id = ?
           AND migration.completed_at IS NULL
           AND migration.aborted_at IS NULL
       )
       ORDER BY lease.cell_id`,
    [sourceCellId]
  )
  for (const cellId of activityCells
    .map((row) => text(row, 'cell_id'))
    .filter((cellId) => cellId !== sourceCellId)) {
    await reconcileReservationAccounting(context, sourceCellId, cellId)
  }
}

async function retireObsoleteDrainMigrations(
  context: AssignmentStoreContext,
  sourceCellId: string
): Promise<void> {
  const candidates = await context.database.query(
    `SELECT migration.user_id, migration.relay_host_id,
         migration.assignment_epoch
       FROM relay_assignment_migrations migration
       JOIN relay_assignments assignment
         ON assignment.user_id = migration.user_id
        AND assignment.relay_host_id = migration.relay_host_id
       WHERE migration.source_cell_id = ?
         AND migration.completed_at IS NULL AND migration.aborted_at IS NULL
         AND assignment.assignment_epoch > migration.assignment_epoch
       ORDER BY migration.user_id, migration.relay_host_id`,
    [sourceCellId]
  )
  for (const candidate of candidates) {
    await retireObsoleteDrainMigration(context, sourceCellId, candidate)
  }
}

async function retireObsoleteDrainMigration(
  context: AssignmentStoreContext,
  sourceCellId: string,
  candidate: SqlRow
): Promise<void> {
  const now = context.now()
  await context.database.transaction(async (transaction) => {
    const identity = {
      userId: text(candidate, 'user_id'),
      relayHostId: text(candidate, 'relay_host_id')
    }
    const assignment = await assignmentRow(transaction, identity)
    const assignmentEpoch = integer(candidate, 'assignment_epoch')
    const migrationRow = (
      await transaction.queryLocked(
        `SELECT * FROM relay_assignment_migrations
           WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?
             AND source_cell_id = ?
             AND completed_at IS NULL AND aborted_at IS NULL`,
        [identity.userId, identity.relayHostId, assignmentEpoch, sourceCellId]
      )
    )[0]
    if (!migrationRow) return
    if (!assignment || integer(assignment, 'assignment_epoch') <= assignmentEpoch) {
      throw new Error('migration_assignment_mismatch')
    }
    const leases = await lockAssignmentActivities(transaction, identity)
    const obsoleteActivityIds = new Set([
      pendingControlActivityId(assignmentEpoch),
      migrationActivityId(assignmentEpoch)
    ])
    if (leases.some((lease) => obsoleteActivityIds.has(text(lease, 'activity_id')))) {
      throw new Error('migration_activity_topology_mismatch')
    }
    await releaseSupersededControlConnectionReservations(
      transaction,
      identity,
      text(migrationRow, 'target_cell_id'),
      assignmentEpoch,
      now
    )
    await transaction.query(
      `UPDATE relay_assignment_migrations SET aborted_at = ?, updated_at = ?
         WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?`,
      [now, now, identity.userId, identity.relayHostId, assignmentEpoch]
    )
  })
}

async function refreshDrainMigrationLeasesOnce(
  context: AssignmentStoreContext,
  input: {
    cellId: string
    cellIncarnation: string
  }
): Promise<void> {
  const now = context.now()
  await context.database.transaction(async (transaction) => {
    await assertDrainCellGeneration(transaction, input.cellId, input.cellIncarnation)
    const assignments = await transaction.queryLocked(
      `SELECT assignment.*
         FROM relay_assignments assignment
         WHERE EXISTS (
           SELECT 1 FROM relay_assignment_migrations migration
           WHERE migration.user_id = assignment.user_id
             AND migration.relay_host_id = assignment.relay_host_id
             AND migration.source_cell_id = ?
             AND migration.completed_at IS NULL
             AND migration.aborted_at IS NULL
         )
         ORDER BY assignment.user_id, assignment.relay_host_id`,
      [input.cellId]
    )
    const activityLeases = await transaction.queryLocked(
      `SELECT lease.*
         FROM relay_assignment_activity_leases lease
         WHERE EXISTS (
           SELECT 1 FROM relay_assignment_migrations migration
           WHERE migration.user_id = lease.user_id
             AND migration.relay_host_id = lease.relay_host_id
             AND migration.source_cell_id = ?
             AND migration.completed_at IS NULL
             AND migration.aborted_at IS NULL
         )
         ORDER BY lease.user_id, lease.relay_host_id, lease.activity_id`,
      [input.cellId]
    )
    const migrations = await transaction.queryLocked(
      `SELECT migration.*
         FROM relay_assignment_migrations migration
         WHERE migration.source_cell_id = ?
           AND migration.completed_at IS NULL
           AND migration.aborted_at IS NULL
         ORDER BY migration.user_id, migration.relay_host_id`,
      [input.cellId]
    )
    const cells = await lockCellInventory(transaction, 'request')
    const assignmentRows = createDrainMigrationRowLookup(assignments, text)
    const leaseRows = createDrainMigrationRowLookup(activityLeases, text)
    for (const migrationRow of migrations) {
      const identity = {
        userId: text(migrationRow, 'user_id'),
        relayHostId: text(migrationRow, 'relay_host_id')
      }
      const assignment = assignmentRows.first(identity)
      assertCurrentMigrationAssignment(assignment, migrationRow)
      const leases = leaseRows.all(identity)
      const migrationLeases = leases.filter((lease) => text(lease, 'activity_kind') === 'migration')
      const assignmentEpoch = integer(migrationRow, 'assignment_epoch')
      const sourceRequestUnits = integer(migrationRow, 'source_request_units')
      const targetCellId = text(migrationRow, 'target_cell_id')
      const expiresAt = now + ASSIGNMENT_LIMITS.migrationLeaseMs
      if (migrationLeases.length > 0) {
        assertAssignmentActivityAccounting(assignment, leases, migrationRow)
        await transaction.query(
          `UPDATE relay_assignment_activity_leases SET expires_at = ?, updated_at = ?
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
          `UPDATE relay_assignments SET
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
        await refreshPendingControlReservation(
          transaction,
          identity,
          targetCellId,
          assignmentEpoch,
          expiresAt,
          now
        )
        continue
      }
      if (
        optionalInteger(migrationRow, 'target_registered_at') === undefined ||
        integer(migrationRow, 'expires_at') > now ||
        sourceRequestUnits < 0 ||
        integer(migrationRow, 'target_reserved_units') !== sourceRequestUnits + 1 ||
        activityLeaseById(leases, migrationActivityId(assignmentEpoch)) ||
        !cells.some((cell) => text(cell, 'cell_id') === targetCellId)
      ) {
        throw new Error('migration_activity_lease_shape_mismatch')
      }
      await adjustCellReservation(context, transaction, targetCellId, sourceRequestUnits)
      await transaction.query(
        `INSERT INTO relay_assignment_activity_leases
           (user_id, relay_host_id, activity_id, activity_kind, cell_id,
            request_units, expires_at, updated_at)
           VALUES (?, ?, ?, 'migration', ?, ?, ?, ?)`,
        [
          identity.userId,
          identity.relayHostId,
          migrationActivityId(assignmentEpoch),
          targetCellId,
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
      await refreshPendingControlReservation(
        transaction,
        identity,
        targetCellId,
        assignmentEpoch,
        expiresAt,
        now
      )
    }
  })
}

export async function assertDrainCellGeneration(
  transaction: RelayDatabase,
  cellId: string,
  cellIncarnation: string
): Promise<void> {
  const cell = (
    await transaction.queryLocked(`SELECT * FROM relay_cells WHERE cell_id = ?`, [cellId])
  )[0]
  const runtime = (
    await transaction.queryLocked(`SELECT * FROM relay_cell_runtime WHERE cell_id = ?`, [cellId])
  )[0]
  if (!cell || integer(cell, 'enabled') !== 0) {
    throw new Error('drain_attempt_admission_enabled')
  }
  if (!runtime || text(runtime, 'cell_incarnation') !== cellIncarnation) {
    throw new Error('drain_attempt_generation_mismatch')
  }
}
