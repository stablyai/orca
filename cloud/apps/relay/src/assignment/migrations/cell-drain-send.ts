import { reconcileReservationAccounting } from '../activity/reservation-accounting.js'
import { optionalText, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import {
  assertDrainCellGeneration,
  type CellDrainAttempt,
  cellDrainAttempt
} from './cell-drain-attempt-rows.js'
import { refreshDrainMigrationLeases } from './drain-migration-leases.js'
import { createDrainMigrationRowLookup } from './drain-migration-row-lookup.js'
import {
  assertAssignmentActivityAccounting,
  assertCurrentMigrationAssignment
} from './migration-checks.js'

const CELL_DRAIN_SEND_PERMIT_MS = 30_000

export async function beginCellDrainSend(
  context: AssignmentStoreContext,
  input: {
    attemptId: string
    cellId: string
    cellIncarnation: string
  }
): Promise<CellDrainAttempt & { shouldSend: boolean }> {
  try {
    return await beginCellDrainSendOnce(context, input)
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'migration_activity_accounting_mismatch') {
      throw error
    }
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
      [input.cellId]
    )
    const cellIds = activityCells
      .map((row) => text(row, 'cell_id'))
      .filter((cellId) => cellId !== input.cellId)
    for (const cellId of cellIds) {
      await reconcileReservationAccounting(context, input.cellId, cellId)
    }
    await refreshDrainMigrationLeases(context, input)
    return await beginCellDrainSendOnce(context, input)
  }
}

async function beginCellDrainSendOnce(
  context: AssignmentStoreContext,
  input: {
    attemptId: string
    cellId: string
    cellIncarnation: string
  }
): Promise<CellDrainAttempt & { shouldSend: boolean }> {
  const now = context.now()
  return await context.database.transaction(async (transaction) => {
    await assertDrainCellGeneration(transaction, input.cellId, input.cellIncarnation)
    const row = (
      await transaction.queryLocked(
        `SELECT * FROM relay_cell_drain_attempt_states
           WHERE attempt_id = ? AND cell_id = ?`,
        [input.attemptId, input.cellId]
      )
    )[0]
    if (!row || text(row, 'cell_incarnation') !== input.cellIncarnation) {
      throw new Error('drain_attempt_not_found')
    }
    if (text(row, 'state') !== 'prepared') {
      return { ...cellDrainAttempt(row), shouldSend: false }
    }
    const assignments = await transaction.queryLocked(
      `SELECT assignment.*
         FROM relay_assignments assignment
         JOIN relay_assignment_migrations migration
           ON migration.user_id = assignment.user_id
          AND migration.relay_host_id = assignment.relay_host_id
         WHERE migration.source_cell_id = ?
           AND migration.completed_at IS NULL AND migration.aborted_at IS NULL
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
    const migrationIncarnations = await transaction.queryLocked(
      `SELECT migration.*,
           (
             SELECT incarnation.source_cell_incarnation
             FROM relay_assignment_migration_incarnations incarnation
             WHERE incarnation.user_id = migration.user_id
               AND incarnation.relay_host_id = migration.relay_host_id
               AND incarnation.assignment_epoch = migration.assignment_epoch
           ) AS source_cell_incarnation,
           (
             SELECT incarnation.target_cell_incarnation
             FROM relay_assignment_migration_incarnations incarnation
             WHERE incarnation.user_id = migration.user_id
               AND incarnation.relay_host_id = migration.relay_host_id
               AND incarnation.assignment_epoch = migration.assignment_epoch
           ) AS target_cell_incarnation
         FROM relay_assignment_migrations migration
         WHERE migration.source_cell_id = ?
           AND migration.completed_at IS NULL AND migration.aborted_at IS NULL
         ORDER BY migration.user_id, migration.relay_host_id`,
      [input.cellId]
    )
    if (
      migrationIncarnations.some(
        (migration) => optionalText(migration, 'source_cell_incarnation') !== input.cellIncarnation
      )
    ) {
      throw new Error('drain_migration_source_incarnation_mismatch')
    }
    const assignmentRows = createDrainMigrationRowLookup(assignments, text)
    const leaseRows = createDrainMigrationRowLookup(activityLeases, text)
    for (const migrationRow of migrationIncarnations) {
      const identity = {
        userId: text(migrationRow, 'user_id'),
        relayHostId: text(migrationRow, 'relay_host_id')
      }
      const assignment = assignmentRows.first(identity)
      assertCurrentMigrationAssignment(assignment, migrationRow)
      assertAssignmentActivityAccounting(assignment, leaseRows.all(identity), migrationRow)
    }
    const sendPermitExpiresAt = now + CELL_DRAIN_SEND_PERMIT_MS
    await transaction.query(
      `UPDATE relay_cell_drain_attempt_states
         SET state = 'send-may-have-started', send_may_have_started_at = ?,
           send_permit_expires_at = ?
         WHERE attempt_id = ?`,
      [now, sendPermitExpiresAt, input.attemptId]
    )
    await transaction.query(
      `INSERT INTO relay_post_drain_migration_pins
         (user_id, relay_host_id, assignment_epoch, drain_attempt_id,
          source_cell_id, source_cell_incarnation, target_cell_id,
          target_cell_incarnation, source_request_units, target_reserved_units,
          pinned_at)
         SELECT migration.user_id, migration.relay_host_id,
           migration.assignment_epoch, ?, migration.source_cell_id,
           incarnation.source_cell_incarnation, migration.target_cell_id,
           incarnation.target_cell_incarnation, migration.source_request_units,
           migration.target_reserved_units, ?
         FROM relay_assignment_migrations migration
         JOIN relay_assignment_migration_incarnations incarnation
           ON incarnation.user_id = migration.user_id
          AND incarnation.relay_host_id = migration.relay_host_id
          AND incarnation.assignment_epoch = migration.assignment_epoch
         WHERE migration.source_cell_id = ?
           AND migration.completed_at IS NULL AND migration.aborted_at IS NULL
         ON CONFLICT (user_id, relay_host_id, assignment_epoch) DO NOTHING`,
      [input.attemptId, now, input.cellId]
    )
    row.state = 'send-may-have-started'
    row.send_may_have_started_at = now
    row.send_permit_expires_at = sendPermitExpiresAt
    return { ...cellDrainAttempt(row), shouldSend: true }
  })
}
