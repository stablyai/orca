import { integer, optionalInteger, optionalText, text } from '../assignment-rows.js'
import type { RelayDatabase, SqlRow } from '../../database/database.js'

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

export function cellDrainAttempt(row: SqlRow): CellDrainAttempt {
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
