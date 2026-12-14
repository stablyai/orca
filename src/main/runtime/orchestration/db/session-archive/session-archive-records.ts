import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type { OrchestrationDb } from '../orchestration-db'

export type SessionArchiveDispatchState = 'active' | 'sealed' | 'superseded'

export type SessionArchiveDispatchRow = {
  dispatch_id: string
  task_id: string
  generation: number
  turn: number
  repo_selector: string | null
  state: SessionArchiveDispatchState
  last_packed_at: string | null
  last_error: string | null
  updated_at: string
}

export function getSessionArchiveDispatch(
  db: OrchestrationDb,
  dispatchId: string
): SessionArchiveDispatchRow | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table returns exactly its row shape.
  return db.db
    .prepare('SELECT * FROM session_archive_dispatches WHERE dispatch_id = ?')
    .get(dispatchId) as SessionArchiveDispatchRow | undefined
}

/** Records the generation a worker host runs a Dispatch under; a later, higher one never goes back. */
export function recordSessionArchiveDispatch(
  db: OrchestrationDb,
  dispatchId: string,
  taskId: string,
  generation: number,
  repoSelector: string | null = null
): void {
  ensureRepoSelectorColumn(db)
  db.db
    .prepare(
      `INSERT INTO session_archive_dispatches (dispatch_id, task_id, generation, repo_selector)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(dispatch_id) DO UPDATE SET
         generation = MAX(generation, excluded.generation),
         repo_selector = COALESCE(excluded.repo_selector, repo_selector),
         updated_at = datetime('now')`
    )
    .run(dispatchId, taskId, generation, repoSelector)
}

/** The next turn number to archive, claimed only while the Dispatch is still active here. */
export function claimNextArchiveTurn(db: OrchestrationDb, dispatchId: string): number | null {
  const claimed: unknown = db.db
    .prepare(
      `UPDATE session_archive_dispatches SET turn = turn + 1, updated_at = datetime('now')
        WHERE dispatch_id = ? AND state = 'active' RETURNING turn`
    )
    .get(dispatchId)
  return integerColumn(claimed, 'turn')
}

export function noteArchiveTurnPacked(
  db: OrchestrationDb,
  dispatchId: string,
  error: string | null
): void {
  db.db
    .prepare(
      `UPDATE session_archive_dispatches
          SET last_packed_at = CASE WHEN ? IS NULL THEN datetime('now') ELSE last_packed_at END,
              last_error = ?, updated_at = datetime('now')
        WHERE dispatch_id = ?`
    )
    .run(error, error, dispatchId)
}

/**
 * Moves a Dispatch out of `active` (sealed for a move, or superseded by the home's re-placement).
 * Refuses a generation older than the one recorded: a late call from a stale home view applies nothing.
 */
export function fenceSessionArchiveDispatch(
  db: OrchestrationDb,
  dispatchId: string,
  state: Exclude<SessionArchiveDispatchState, 'active'>,
  generation: number
): boolean {
  const result = db.db
    .prepare(
      `UPDATE session_archive_dispatches
          SET state = ?, generation = ?, updated_at = datetime('now')
        WHERE dispatch_id = ? AND generation <= ? AND state != 'superseded'`
    )
    // The accepted generation is kept, so a later call from an older view applies nothing.
    .run(state, generation, dispatchId, generation)
  return result.changes > 0
}

/** True when the home has moved this Dispatch's Task on: the copy here must not resume. */
export function isSessionArchiveDispatchFenced(db: OrchestrationDb, dispatchId: string): boolean {
  const row = getSessionArchiveDispatch(db, dispatchId)
  return row !== undefined && row.state !== 'active'
}

export type TaskMoveState = 'idle' | 'moving' | 'resuming' | 'failed'
export type TaskMovePhase = 'sealing' | 'sealed' | 'starting'

export type TaskMoveGenerationRow = {
  task_id: string
  generation: number
  current_dispatch_id: string | null
  state: TaskMoveState
  operation_id: string | null
  phase: TaskMovePhase | null
  target: string | null
  request_key: string | null
  auto_attempts: number
  next_attempt_at: number | null
  last_error: string | null
  updated_at: string
}

export function getTaskMoveGeneration(
  db: OrchestrationDb,
  taskId: string
): TaskMoveGenerationRow | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table returns exactly its row shape.
  return db.db.prepare('SELECT * FROM task_move_generations WHERE task_id = ?').get(taskId) as
    | TaskMoveGenerationRow
    | undefined
}

/**
 * Compare-and-set: begins a move or resume of `fromDispatchId` while nothing else moves the Task.
 * The caller checks, in the same transaction, that it is the Task's live attempt. A resume skips
 * the seal (its host is gone). Returns the operation, or null when another one holds the Task.
 */
export function beginTaskMove(
  db: OrchestrationDb,
  taskId: string,
  fromDispatchId: string,
  kind: Extract<TaskMoveState, 'moving' | 'resuming'>,
  target: string
): TaskMoveGenerationRow | null {
  db.db
    .prepare(
      `INSERT INTO task_move_generations (task_id, generation, current_dispatch_id)
       VALUES (?, 0, ?) ON CONFLICT(task_id) DO NOTHING`
    )
    .run(taskId, fromDispatchId)
  const changed = db.db
    .prepare(
      `UPDATE task_move_generations
          SET generation = generation + 1, state = ?, current_dispatch_id = ?, last_error = NULL,
              operation_id = ?, phase = ?, target = ?, request_key = ?,
              auto_attempts = auto_attempts + CASE WHEN ? = 'resuming' THEN 1 ELSE 0 END,
              updated_at = datetime('now')
        WHERE task_id = ? AND (state = 'idle' OR (state = 'failed' AND phase IS NULL))`
    )
    .run(
      kind,
      fromDispatchId,
      randomUUID(),
      kind === 'moving' ? 'sealing' : 'sealed',
      target,
      randomUUID(),
      kind,
      taskId
    )
  return changed.changes > 0 ? (getTaskMoveGeneration(db, taskId) ?? null) : null
}

/**
 * Takes a failed move of `fromDispatchId` up again where it stopped: after the seal it may go to a
 * new target; once its start was sent it continues to the same target under the same request key,
 * so an uncertain start is reconciled, never doubled.
 */
export function continueTaskMove(
  db: OrchestrationDb,
  taskId: string,
  fromDispatchId: string,
  target: string
): TaskMoveGenerationRow | null {
  const changed = db.db
    .prepare(
      `UPDATE task_move_generations
          SET state = 'moving', last_error = NULL, updated_at = datetime('now'),
              target = CASE WHEN phase = 'sealed' THEN ? ELSE target END,
              request_key = CASE WHEN phase = 'sealed' AND target IS NOT ? THEN ? ELSE request_key END
        WHERE task_id = ? AND state = 'failed' AND current_dispatch_id = ?
          AND (phase = 'sealed' OR (phase = 'starting' AND target = ?))`
    )
    .run(target, target, randomUUID(), taskId, fromDispatchId, target)
  return changed.changes > 0 ? (getTaskMoveGeneration(db, taskId) ?? null) : null
}

export function setTaskMovePhase(
  db: OrchestrationDb,
  taskId: string,
  generation: number,
  phase: TaskMovePhase
): boolean {
  return (
    db.db
      .prepare(
        `UPDATE task_move_generations SET phase = ?, updated_at = datetime('now')
          WHERE task_id = ? AND generation = ? AND state IN ('moving', 'resuming')`
      )
      .run(phase, taskId, generation).changes > 0
  )
}

/** The move landed: the new attempt is the Task's current one. */
export function finishTaskMove(
  db: OrchestrationDb,
  taskId: string,
  generation: number,
  toDispatchId: string
): boolean {
  return (
    db.db
      .prepare(
        `UPDATE task_move_generations
            SET current_dispatch_id = ?, state = 'idle', phase = NULL, next_attempt_at = NULL,
                updated_at = datetime('now')
          WHERE task_id = ? AND generation = ? AND state IN ('moving', 'resuming')`
      )
      .run(toDispatchId, taskId, generation).changes > 0
  )
}

/** A move this process is not running (its coordinator restarted mid-move) is taken up as failed. */
export function reclaimOrphanedTaskMove(db: OrchestrationDb, taskId: string): void {
  db.db
    .prepare(
      `UPDATE task_move_generations
          SET state = 'failed', last_error = 'The coordinator restarted during this move.',
              phase = CASE WHEN phase = 'sealing' THEN NULL ELSE phase END,
              updated_at = datetime('now')
        WHERE task_id = ? AND state IN ('moving', 'resuming')`
    )
    .run(taskId)
}

/** The move stopped: its phase stays, so a retry continues it from there. */
export function failTaskMove(
  db: OrchestrationDb,
  taskId: string,
  generation: number,
  error: string,
  retryAt: number | null
): void {
  db.db
    .prepare(
      `UPDATE task_move_generations
          SET state = 'failed', last_error = ?, next_attempt_at = ?,
              phase = CASE WHEN phase = 'sealing' THEN NULL ELSE phase END,
              updated_at = datetime('now')
        WHERE task_id = ? AND generation = ? AND state IN ('moving', 'resuming')`
    )
    .run(error, retryAt, taskId, generation)
}

/**
 * Rolls a re-placement that never settled back to sealed, retargetable, under a new generation and
 * operation: the stuck try can no longer finish it, and the next move sends a start of its own.
 */
export function rollBackTaskMove(
  db: OrchestrationDb,
  taskId: string,
  generation: number,
  operationId: string | null
): boolean {
  return (
    db.db
      .prepare(
        `UPDATE task_move_generations
            SET generation = generation + 1, state = 'failed', phase = 'sealed', target = NULL,
                operation_id = ?, request_key = ?, next_attempt_at = NULL,
                last_error = 'Its start never answered; it was rolled back.',
                updated_at = datetime('now')
          WHERE task_id = ? AND generation = ? AND operation_id IS ?
            AND phase IN ('sealed', 'starting') AND state IN ('moving', 'resuming', 'failed')`
      )
      .run(randomUUID(), randomUUID(), taskId, generation, operationId).changes > 0
  )
}

/** A move or resume holds the Task and carries this attempt off its host. */
export function isTaskMovingFrom(db: OrchestrationDb, dispatchId: string): boolean {
  return (
    db.db
      .prepare(
        `SELECT 1 FROM task_move_generations
          WHERE current_dispatch_id = ? AND state IN ('moving', 'resuming')`
      )
      .get(dispatchId) !== undefined
  )
}

const IntegerColumns = lazyZodSchema(() =>
  z.record(z.string(), z.unknown()).transform((row) => row)
)

function integerColumn(row: unknown, column: string): number | null {
  const parsed = IntegerColumns.safeParse(row)
  const value = parsed.success ? parsed.data[column] : undefined
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null
}

const checkedDatabases = new WeakSet<OrchestrationDb>()

/** A database an earlier build of this table created lacks the column; add it once. */
function ensureRepoSelectorColumn(db: OrchestrationDb): void {
  if (checkedDatabases.has(db)) {
    return
  }
  const columns = db.db.prepare('PRAGMA table_info(session_archive_dispatches)').all()
  if (!columns.some((column) => column.name === 'repo_selector')) {
    db.db.exec('ALTER TABLE session_archive_dispatches ADD COLUMN repo_selector TEXT')
  }
  checkedDatabases.add(db)
}
