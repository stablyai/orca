import { integer, optionalInteger, optionalText, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import {
  assertDrainCellGeneration,
  type CellDrainAttempt,
  cellDrainAttempt
} from './cell-drain-attempt-rows.js'
import { refreshDrainMigrationLeases } from './drain-migration-leases.js'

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
    if (text(row, 'state') === 'application-receipt') {
      return cellDrainAttempt(row)
    }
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
    if (text(row, 'state') === 'proven-not-delivered') {
      return cellDrainAttempt(row)
    }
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
    if (now < retryAfter) {
      throw new Error('drain_recovery_too_early')
    }
    const attemptId = text(attempt, 'attempt_id')
    if (text(attempt, 'cell_incarnation') !== input.cellIncarnation) {
      const priorRecovery = (
        await transaction.queryLocked(
          `SELECT attempted_at FROM relay_cell_drain_recovery_attempts
             WHERE drain_attempt_id = ? AND cell_incarnation = ?`,
          [attemptId, input.cellIncarnation]
        )
      )[0]
      if (priorRecovery) {
        return { shouldSend: false, retryAfter }
      }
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
