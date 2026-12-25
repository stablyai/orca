import { reconcileReservationAccounting } from '../activity/reservation-accounting.js'
import { integer, optionalInteger, optionalText, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import { assertDrainCellGeneration, refreshDrainMigrationLeases } from './drain-migration-leases.js'
import { createDrainMigrationRowLookup } from './drain-migration-row-lookup.js'
import {
  assertAssignmentActivityAccounting,
  assertCurrentMigrationAssignment
} from './migration-checks.js'
import type { SqlRow } from '../../database/database.js'

type CellDrainAttemptState =
  | 'prepared'
  | 'send-may-have-started'
  | 'application-receipt'
  | 'proven-not-delivered'

export type CellDrainAttempt = {
  attemptId: string
  cellId: string
  cellIncarnation: string
  traceValue: string
  plannedGraceMs: number
  state: CellDrainAttemptState
  preparedAt: number
  sendMayHaveStartedAt?: number
  sendPermitExpiresAt?: number
  applicationReceiptAt?: number
  backendSuccessStatus?: number
  backendInstance?: string
  receiptCellIncarnation?: string
  retryAfter?: number
  recoverForwardAttemptedAt?: number
  provenNotDeliveredAt?: number
}

const CELL_DRAIN_SEND_PERMIT_MS = 30_000

export async function prepareCellDrainAttempt(
  context: AssignmentStoreContext,
  input: {
    attemptId: string
    cellId: string
    cellIncarnation: string
    traceValue: string
    plannedGraceMs: number
  }
): Promise<CellDrainAttempt & { shouldSend: false }> {
  // Rolling a switched-on cell needs a flip back first (design default 4).
  await context.reserveModes.refuseReserveCell(input.cellId)
  const now = context.now()
  return await context.database.transaction(async (transaction) => {
    await assertDrainCellGeneration(transaction, input.cellId, input.cellIncarnation)
    const existing = (
      await transaction.queryLocked(
        `SELECT * FROM relay_cell_drain_attempt_states
           WHERE cell_id = ? ORDER BY prepared_at DESC LIMIT 1`,
        [input.cellId]
      )
    )[0]
    if (existing) {
      if (text(existing, 'attempt_id') === input.attemptId) {
        if (
          text(existing, 'cell_incarnation') !== input.cellIncarnation ||
          text(existing, 'trace_value') !== input.traceValue ||
          integer(existing, 'planned_grace_ms') !== input.plannedGraceMs
        ) {
          throw new Error('drain_attempt_generation_mismatch')
        }
        return { ...cellDrainAttempt(existing), shouldSend: false }
      }
      if (
        text(existing, 'state') !== 'proven-not-delivered' ||
        text(existing, 'cell_incarnation') !== input.cellIncarnation
      ) {
        throw new Error('drain_attempt_generation_mismatch')
      }
    }
    await transaction.query(
      `INSERT INTO relay_cell_drain_attempt_states
         (attempt_id, cell_id, cell_incarnation, trace_value, planned_grace_ms,
          state, prepared_at, send_may_have_started_at, send_permit_expires_at,
          application_receipt_at, backend_success_status, backend_instance,
          receipt_cell_incarnation, retry_after, recover_forward_attempted_at,
          proven_not_delivered_at)
         VALUES (?, ?, ?, ?, ?, 'prepared', ?, NULL, NULL, NULL, NULL, NULL,
          NULL, NULL, NULL, NULL)`,
      [
        input.attemptId,
        input.cellId,
        input.cellIncarnation,
        input.traceValue,
        input.plannedGraceMs,
        now
      ]
    )
    return {
      attemptId: input.attemptId,
      cellId: input.cellId,
      cellIncarnation: input.cellIncarnation,
      traceValue: input.traceValue,
      plannedGraceMs: input.plannedGraceMs,
      state: 'prepared',
      preparedAt: now,
      shouldSend: false
    }
  })
}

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

export async function recordCellDrainApplicationReceipt(
  context: AssignmentStoreContext,
  input: {
    attemptId: string
    cellId: string
    cellIncarnation: string
    traceValue: string
    backendStatus: number
    backendInstance?: string
  }
): Promise<CellDrainAttempt> {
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
    if (
      !row ||
      text(row, 'cell_incarnation') !== input.cellIncarnation ||
      text(row, 'trace_value') !== input.traceValue
    ) {
      throw new Error('drain_attempt_not_found')
    }
    if (text(row, 'state') === 'application-receipt') return cellDrainAttempt(row)
    if (
      text(row, 'state') !== 'send-may-have-started' ||
      input.backendStatus < 200 ||
      input.backendStatus >= 300
    ) {
      throw new Error('drain_application_receipt_invalid')
    }
    const retryAfter = now + integer(row, 'planned_grace_ms') + 30_000
    await transaction.query(
      `UPDATE relay_cell_drain_attempt_states
         SET state = 'application-receipt', application_receipt_at = ?,
           backend_success_status = ?, backend_instance = ?,
           receipt_cell_incarnation = ?, retry_after = ?
         WHERE attempt_id = ?`,
      [
        now,
        input.backendStatus,
        input.backendInstance,
        input.cellIncarnation,
        retryAfter,
        input.attemptId
      ]
    )
    row.state = 'application-receipt'
    row.application_receipt_at = now
    row.backend_success_status = input.backendStatus
    row.backend_instance = input.backendInstance ?? null
    row.receipt_cell_incarnation = input.cellIncarnation
    row.retry_after = retryAfter
    return cellDrainAttempt(row)
  })
}

export async function proveCellDrainNotDelivered(
  context: AssignmentStoreContext,
  input: {
    attemptId: string
    cellId: string
    cellIncarnation: string
  }
): Promise<CellDrainAttempt> {
  const now = context.now()
  return await context.database.transaction(async (transaction) => {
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
    if (text(row, 'state') === 'proven-not-delivered') return cellDrainAttempt(row)
    if (text(row, 'state') !== 'send-may-have-started') {
      throw new Error('drain_delivery_proof_invalid')
    }
    await transaction.query(
      `UPDATE relay_cell_drain_attempt_states
         SET state = 'proven-not-delivered', proven_not_delivered_at = ?
         WHERE attempt_id = ?`,
      [now, input.attemptId]
    )
    row.state = 'proven-not-delivered'
    row.proven_not_delivered_at = now
    return cellDrainAttempt(row)
  })
}

export async function prepareCellDrainRecovery(
  context: AssignmentStoreContext,
  input: {
    attemptId?: string
    cellId: string
    cellIncarnation: string
  }
): Promise<{
  shouldSend: boolean
  retryAfter: number
  preparedAttempt?: CellDrainAttempt
}> {
  await refreshDrainMigrationLeases(context, input)
  const now = context.now()
  return await context.database.transaction(async (transaction) => {
    await assertDrainCellGeneration(transaction, input.cellId, input.cellIncarnation)
    const attempt = (
      await transaction.queryLocked(
        `SELECT * FROM relay_cell_drain_attempt_states
           WHERE cell_id = ?
           ORDER BY prepared_at DESC LIMIT 1`,
        [input.cellId]
      )
    )[0]
    if (!attempt || (input.attemptId && text(attempt, 'attempt_id') !== input.attemptId)) {
      throw new Error('drain_application_receipt_missing')
    }
    if (text(attempt, 'state') === 'prepared') {
      if (text(attempt, 'cell_incarnation') !== input.cellIncarnation) {
        throw new Error('drain_application_receipt_missing')
      }
      return {
        shouldSend: false,
        retryAfter: now,
        preparedAttempt: cellDrainAttempt(attempt)
      }
    }
    const applicationReceiptAt = optionalInteger(attempt, 'application_receipt_at')
    const backendSuccessStatus = optionalInteger(attempt, 'backend_success_status')
    const retryAfter = optionalInteger(attempt, 'retry_after')
    if (
      text(attempt, 'state') !== 'application-receipt' ||
      optionalText(attempt, 'receipt_cell_incarnation') !== text(attempt, 'cell_incarnation') ||
      applicationReceiptAt === undefined ||
      backendSuccessStatus === undefined ||
      backendSuccessStatus < 200 ||
      backendSuccessStatus >= 300 ||
      retryAfter === undefined
    ) {
      throw new Error('drain_application_receipt_missing')
    }
    if (now < retryAfter) throw new Error('drain_recovery_too_early')
    const attemptId = text(attempt, 'attempt_id')
    if (text(attempt, 'cell_incarnation') !== input.cellIncarnation) {
      const priorRecovery = (
        await transaction.queryLocked(
          `SELECT attempted_at FROM relay_cell_drain_recovery_attempts
             WHERE drain_attempt_id = ? AND cell_incarnation = ?`,
          [attemptId, input.cellIncarnation]
        )
      )[0]
      if (priorRecovery) return { shouldSend: false, retryAfter }
      await transaction.query(
        `INSERT INTO relay_cell_drain_recovery_attempts
           (drain_attempt_id, cell_incarnation, attempted_at) VALUES (?, ?, ?)`,
        [attemptId, input.cellIncarnation, now]
      )
      return { shouldSend: true, retryAfter }
    }
    if (optionalInteger(attempt, 'recover_forward_attempted_at') !== undefined) {
      return { shouldSend: false, retryAfter }
    }
    await transaction.query(
      `UPDATE relay_cell_drain_attempt_states SET recover_forward_attempted_at = ?
         WHERE attempt_id = ? AND recover_forward_attempted_at IS NULL`,
      [now, attemptId]
    )
    return { shouldSend: true, retryAfter }
  })
}

function cellDrainAttempt(row: SqlRow): CellDrainAttempt {
  const state = text(row, 'state')
  if (
    !['prepared', 'send-may-have-started', 'application-receipt', 'proven-not-delivered'].includes(
      state
    )
  ) {
    throw new Error('invalid_drain_attempt_state')
  }
  return {
    attemptId: text(row, 'attempt_id'),
    cellId: text(row, 'cell_id'),
    cellIncarnation: text(row, 'cell_incarnation'),
    traceValue: text(row, 'trace_value'),
    plannedGraceMs: integer(row, 'planned_grace_ms'),
    state: state as CellDrainAttemptState,
    preparedAt: integer(row, 'prepared_at'),
    sendMayHaveStartedAt: optionalInteger(row, 'send_may_have_started_at'),
    sendPermitExpiresAt: optionalInteger(row, 'send_permit_expires_at'),
    applicationReceiptAt: optionalInteger(row, 'application_receipt_at'),
    backendSuccessStatus: optionalInteger(row, 'backend_success_status'),
    backendInstance: optionalText(row, 'backend_instance'),
    receiptCellIncarnation: optionalText(row, 'receipt_cell_incarnation'),
    retryAfter: optionalInteger(row, 'retry_after'),
    recoverForwardAttemptedAt: optionalInteger(row, 'recover_forward_attempted_at'),
    provenNotDeliveredAt: optionalInteger(row, 'proven_not_delivered_at')
  }
}
