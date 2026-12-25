import { integer, optionalText, text } from '../../assignment/assignment-rows.js'
import type { AssignmentStoreContext } from '../../assignment/assignment-store-context.js'
import {
  assertActiveCellFenceAttempt,
  assertCellFenceAttemptBase,
  CELL_FENCE_ATTEMPT_SELECT,
  type CellFenceApplyInvocation,
  cellFenceApplyInvocation,
  type CellFenceAttempt,
  cellFenceAttempt,
  type CellFenceAttemptEvidence,
  lockedCellFenceAttempt
} from './cell-fence-attempt-rows.js'

const CELL_FENCE_ATTEMPT_TTL_MS = 60 * 60 * 1_000

export async function prepareCellFenceAttempt(
  context: AssignmentStoreContext,
  input: CellFenceAttemptEvidence
): Promise<CellFenceAttempt> {
  const now = context.now()
  return await context.database.transaction(async (transaction) => {
    let createdAt = now
    const cell = (
      await transaction.queryLocked(`SELECT * FROM relay_cells WHERE cell_id = ?`, [input.cellId])
    )[0]
    if (!cell) {
      throw new Error('cell_not_found')
    }
    if (integer(cell, 'enabled') !== 0) {
      throw new Error('cell_fence_admission_enabled')
    }
    const runtime = (
      await transaction.queryLocked(`SELECT * FROM relay_cell_runtime WHERE cell_id = ?`, [
        input.cellId
      ])
    )[0]
    if (!runtime || text(runtime, 'cell_incarnation') !== input.cellIncarnation) {
      throw new Error('cell_fence_runtime_mismatch')
    }
    const existing = (
      await transaction.queryLocked(
        `${CELL_FENCE_ATTEMPT_SELECT}
           WHERE attempts.cell_id = ? ORDER BY attempts.created_at DESC LIMIT 1`,
        [input.cellId]
      )
    )[0]
    if (existing) {
      const attempt = cellFenceAttempt(existing)
      if (!attempt.completedAt && !attempt.abortedAt) {
        assertCellFenceAttemptBase(existing, input)
        return attempt
      }
      createdAt = Math.max(now, attempt.createdAt + 1)
    } else {
      const activeFence = (
        await transaction.queryLocked(
          `SELECT cell_id FROM relay_cell_fences
             WHERE cell_id = ? AND cell_incarnation = ? AND expires_at > ?`,
          [input.cellId, input.cellIncarnation, now]
        )
      )[0]
      if (activeFence) {
        throw new Error('cell_fence_already_attested')
      }
    }
    const expiresAt = createdAt + CELL_FENCE_ATTEMPT_TTL_MS
    await transaction.query(
      `INSERT INTO relay_cell_fence_attempts
         (attempt_id, environment, cell_id, cell_incarnation, mig_name, instance_group,
          generation_identity, fence_commit, plan_sha256, gce_operation, created_at,
          expires_at, apply_started_at, completed_at, aborted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL, NULL)`,
      [
        input.attemptId,
        input.environment,
        input.cellId,
        input.cellIncarnation,
        input.migName,
        input.instanceGroup,
        input.generationIdentity,
        input.fenceCommit,
        input.planSha256,
        createdAt,
        expiresAt
      ]
    )
    await transaction.query(
      `INSERT INTO relay_cell_fence_plan_bindings
         (attempt_id, plan_object_name, plan_object_generation, var_file_sha256,
          terraform_state_lineage, terraform_state_serial,
          terraform_state_object_generation, terraform_state_object_sha256,
          request_reason)
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
      [
        input.attemptId,
        input.planObjectName,
        input.varFileSha256,
        input.terraformStateLineage,
        input.terraformStateSerial,
        input.terraformStateObjectGeneration,
        input.terraformStateObjectSha256,
        input.requestReason
      ]
    )
    const { planObjectGeneration: _ignored, ...prepared } = input
    return { ...prepared, createdAt, expiresAt }
  })
}

export async function bindCellFencePlanGeneration(
  context: AssignmentStoreContext,
  input: CellFenceAttemptEvidence,
  planObjectGeneration: string
): Promise<CellFenceAttempt> {
  const now = context.now()
  return await context.database.transaction(async (transaction) => {
    const row = await lockedCellFenceAttempt(transaction, input.attemptId)
    assertCellFenceAttemptBase(row, input)
    if (integer(row, 'expires_at') <= now) {
      throw new Error('cell_fence_attempt_expired')
    }
    if (row.apply_started_at !== null) {
      throw new Error('cell_fence_apply_already_started')
    }
    if (row.completed_at !== null || row.aborted_at !== null) {
      throw new Error('cell_fence_attempt_terminal')
    }
    const existing = optionalText(row, 'plan_object_generation')
    if (existing && existing !== planObjectGeneration) {
      throw new Error('cell_fence_plan_generation_mismatch')
    }
    if (!existing) {
      await transaction.query(
        `UPDATE relay_cell_fence_plan_bindings
           SET plan_object_generation = ? WHERE attempt_id = ?`,
        [planObjectGeneration, input.attemptId]
      )
      row.plan_object_generation = planObjectGeneration
    }
    return cellFenceAttempt(row)
  })
}

export async function startCellFenceApply(
  context: AssignmentStoreContext,
  input: CellFenceAttemptEvidence,
  invocationId: string,
  requestReason: string
): Promise<{ attempt: CellFenceAttempt; invocation: CellFenceApplyInvocation }> {
  const now = context.now()
  return await context.database.transaction(async (transaction) => {
    if (requestReason !== `${input.requestReason}/${invocationId}`) {
      throw new Error('cell_fence_invocation_mismatch')
    }
    const row = await lockedCellFenceAttempt(transaction, input.attemptId)
    assertActiveCellFenceAttempt(row, input, now)
    const existing = (
      await transaction.queryLocked(
        `SELECT * FROM relay_cell_fence_apply_invocations WHERE invocation_id = ?`,
        [invocationId]
      )
    )[0]
    if (existing) {
      if (
        text(existing, 'attempt_id') !== input.attemptId ||
        text(existing, 'request_reason') !== requestReason
      ) {
        throw new Error('cell_fence_invocation_mismatch')
      }
      return {
        attempt: cellFenceAttempt(row),
        invocation: cellFenceApplyInvocation(existing)
      }
    }
    if (row.apply_started_at === null) {
      await transaction.query(
        `UPDATE relay_cell_fence_attempts SET apply_started_at = ? WHERE attempt_id = ?`,
        [now, input.attemptId]
      )
      row.apply_started_at = now
    }
    await transaction.query(
      `INSERT INTO relay_cell_fence_apply_invocations
         (invocation_id, attempt_id, request_reason, started_at, gce_operation)
         VALUES (?, ?, ?, ?, NULL)`,
      [invocationId, input.attemptId, requestReason, now]
    )
    return {
      attempt: cellFenceAttempt(row),
      invocation: { invocationId, requestReason, startedAt: now }
    }
  })
}

export async function recordCellFenceOperation(
  context: AssignmentStoreContext,
  input: CellFenceAttemptEvidence,
  invocationId: string,
  requestReason: string,
  gceOperation: string
): Promise<{ attempt: CellFenceAttempt; invocation: CellFenceApplyInvocation }> {
  const now = context.now()
  return await context.database.transaction(async (transaction) => {
    if (requestReason !== `${input.requestReason}/${invocationId}`) {
      throw new Error('cell_fence_invocation_mismatch')
    }
    const row = await lockedCellFenceAttempt(transaction, input.attemptId)
    assertActiveCellFenceAttempt(row, input, now)
    if (row.apply_started_at === null) {
      throw new Error('cell_fence_apply_not_started')
    }
    const invocation = (
      await transaction.queryLocked(
        `SELECT * FROM relay_cell_fence_apply_invocations WHERE invocation_id = ?`,
        [invocationId]
      )
    )[0]
    if (
      !invocation ||
      text(invocation, 'attempt_id') !== input.attemptId ||
      text(invocation, 'request_reason') !== requestReason
    ) {
      throw new Error('cell_fence_invocation_mismatch')
    }
    const existing = invocation.gce_operation
    if (existing !== null && existing !== gceOperation) {
      throw new Error('cell_fence_operation_mismatch')
    }
    await transaction.query(
      `UPDATE relay_cell_fence_apply_invocations
         SET gce_operation = ? WHERE invocation_id = ?`,
      [gceOperation, invocationId]
    )
    invocation.gce_operation = gceOperation
    await transaction.query(
      `UPDATE relay_cell_fence_attempts SET gce_operation = ? WHERE attempt_id = ?`,
      [gceOperation, input.attemptId]
    )
    row.gce_operation = gceOperation
    return {
      attempt: cellFenceAttempt(row),
      invocation: cellFenceApplyInvocation(invocation)
    }
  })
}

export async function latestCellFenceAttempt(
  context: AssignmentStoreContext,
  cellId: string
): Promise<CellFenceAttempt | null> {
  const rows = await context.database.query(
    `${CELL_FENCE_ATTEMPT_SELECT}
       WHERE attempts.cell_id = ? ORDER BY attempts.created_at DESC LIMIT 1`,
    [cellId]
  )
  if (rows.length === 0) {
    return null
  }
  const attempt = cellFenceAttempt(rows[0]!)
  const invocations = await context.database.query(
    `SELECT * FROM relay_cell_fence_apply_invocations
       WHERE attempt_id = ? ORDER BY started_at, invocation_id`,
    [attempt.attemptId]
  )
  return {
    ...attempt,
    applyInvocations: invocations.map(cellFenceApplyInvocation)
  }
}

export async function abortCellFenceAttempt(
  context: AssignmentStoreContext,
  input: CellFenceAttemptEvidence
): Promise<CellFenceAttempt> {
  return await context.database.transaction(async (transaction) => {
    const row = await lockedCellFenceAttempt(transaction, input.attemptId)
    assertCellFenceAttemptBase(row, input)
    if (row.completed_at !== null) {
      throw new Error('cell_fence_attempt_completed')
    }
    if (row.aborted_at !== null) {
      throw new Error('cell_fence_attempt_aborted')
    }
    if (row.apply_started_at !== null || row.gce_operation !== null) {
      throw new Error('cell_fence_apply_may_have_started')
    }
    const abortedAt = context.now()
    await transaction.query(
      `UPDATE relay_cell_fence_attempts SET aborted_at = ? WHERE attempt_id = ?`,
      [abortedAt, input.attemptId]
    )
    row.aborted_at = abortedAt
    return cellFenceAttempt(row)
  })
}
