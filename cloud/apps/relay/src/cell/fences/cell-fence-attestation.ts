import { integer, text } from '../../assignment/assignment-rows.js'
import type { AssignmentStoreContext } from '../../assignment/assignment-store-context.js'
import {
  assertActiveCellFenceAttempt,
  assertCellFenceAttemptEvidence,
  type CellFenceAttempt,
  cellFenceAttempt,
  type CellFenceAttemptEvidence,
  lockedCellFenceAttempt
} from './cell-fence-attempt-rows.js'
import { CELL_FENCE_TTL_MS, recordCommittedCellFence } from './cell-fences.js'

export async function attestCellFenceAttempt(
  context: AssignmentStoreContext,
  input: CellFenceAttemptEvidence,
  gceOperation: string
): Promise<{ expiresAt: number; attempt: CellFenceAttempt }> {
  const now = context.now()
  return await context.database.transaction(async (transaction) => {
    const attemptRow = await lockedCellFenceAttempt(transaction, input.attemptId)
    assertCellFenceAttemptEvidence(attemptRow, input)
    if (attemptRow.completed_at !== null) {
      if (attemptRow.gce_operation !== gceOperation) {
        throw new Error('cell_fence_operation_not_attested')
      }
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
      if (
        !runtime ||
        text(runtime, 'cell_incarnation') !== input.cellIncarnation ||
        integer(runtime, 'last_heartbeat_at') > now - context.heartbeatTtlMs
      ) {
        throw new Error('cell_fence_runtime_not_stale')
      }
      const expiresAt = now + CELL_FENCE_TTL_MS
      await transaction.query(
        `INSERT INTO relay_cell_fences
           (cell_id, cell_incarnation, attested_at, expires_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT (cell_id) DO UPDATE SET
             cell_incarnation = excluded.cell_incarnation,
             attested_at = excluded.attested_at,
             expires_at = excluded.expires_at`,
        [input.cellId, input.cellIncarnation, now, expiresAt]
      )
      await recordCommittedCellFence(
        transaction,
        input.cellId,
        input.cellIncarnation,
        input.attemptId,
        now,
        expiresAt
      )
      return {
        expiresAt,
        attempt: cellFenceAttempt(attemptRow)
      }
    }
    assertActiveCellFenceAttempt(attemptRow, input, now)
    if (attemptRow.apply_started_at === null || attemptRow.gce_operation !== gceOperation) {
      throw new Error('cell_fence_operation_not_attested')
    }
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
    if (
      !runtime ||
      text(runtime, 'cell_incarnation') !== input.cellIncarnation ||
      integer(runtime, 'last_heartbeat_at') > now - context.heartbeatTtlMs
    ) {
      throw new Error('cell_fence_runtime_not_stale')
    }
    const expiresAt = now + CELL_FENCE_TTL_MS
    await transaction.query(
      `INSERT INTO relay_cell_fences
         (cell_id, cell_incarnation, attested_at, expires_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (cell_id) DO UPDATE SET
           cell_incarnation = excluded.cell_incarnation,
           attested_at = excluded.attested_at,
           expires_at = excluded.expires_at`,
      [input.cellId, input.cellIncarnation, now, expiresAt]
    )
    await recordCommittedCellFence(
      transaction,
      input.cellId,
      input.cellIncarnation,
      input.attemptId,
      now,
      expiresAt
    )
    await transaction.query(
      `UPDATE relay_cell_fence_attempts SET completed_at = ? WHERE attempt_id = ?`,
      [now, input.attemptId]
    )
    attemptRow.completed_at = now
    return { expiresAt, attempt: cellFenceAttempt(attemptRow) }
  })
}
