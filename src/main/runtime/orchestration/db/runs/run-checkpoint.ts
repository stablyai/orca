import type { RunCheckpoint, RunCheckpointView } from '#shared/orchestration/run-checkpoint'
import type Database from '../../../../sqlite/sync-database'
import { OrchestrationError } from '../../orchestration-error'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import type { RunRow } from '../orchestration-records'

const HISTORY_LIMIT = 10

function changedCoordinator() {
  return new OrchestrationError('consumer_fenced', 'The Run changed coordinators. Read it again.')
}

// A retry reservation keeps the failed Dispatch id only to restore it if the server refuses.
const CURRENT_DISPATCH_ID = "CASE WHEN p.state = 'accepted' THEN p.dispatch_id ELSE d.id END"

// A restarted worker can keep its Dispatch id but change its consumer generation.
const TASK_JOIN = `LEFT JOIN tasks t ON t.id = c.task_id AND t.run_id = c.run_id
  LEFT JOIN dispatch_contexts d ON d.id = (
    SELECT id FROM dispatch_contexts WHERE task_id = t.id AND run_id = t.run_id
    AND status IN ('pending', 'dispatched') ORDER BY rowid DESC LIMIT 1
  )
  LEFT JOIN remote_placements p ON d.id IS NULL AND p.task_id = t.id AND p.run_id = t.run_id
    AND EXISTS (SELECT 1 FROM remote_run_links l WHERE l.conversation_id = p.conversation_id
      AND l.run_id = t.run_id AND l.state = 'open')`

export function showCheckpoint(
  db: Database.Database,
  run: Pick<RunRow, 'id' | 'consumer_generation'>
): RunCheckpointView {
  const row = db
    .prepare(
      `SELECT c.revision, c.saved_at, c.note, c.task_id, t.status, ${CURRENT_DISPATCH_ID} AS dispatch_id, p.state AS placement,
       c.coordinator_generation IS NOT r.consumer_generation AS coordinator_changed,
       (c.task_status IS NOT t.status OR c.dispatch_id IS NOT ${CURRENT_DISPATCH_ID} OR
        c.remote_placement IS NOT p.state OR
        c.remote_conversation_id IS NOT p.conversation_id OR c.remote_request_key IS NOT p.request_key OR
        c.dispatch_generation IS NOT d.consumer_generation) AS task_changed
     FROM runs r LEFT JOIN run_checkpoints c ON c.run_id = r.id
     ${TASK_JOIN}
     WHERE r.id = ? AND r.consumer_generation = ?
     ORDER BY c.revision DESC LIMIT 1`
    )
    .get(run.id, run.consumer_generation)
  if (!row) {
    throw changedCoordinator()
  }
  const revision = Number(row.revision)
  const taskId = typeof row.task_id === 'string' ? row.task_id : null
  return {
    runId: run.id,
    revision,
    saved: revision
      ? { revision, savedAt: String(row.saved_at), note: String(row.note), taskId }
      : null,
    currentTask:
      taskId && typeof row.status === 'string'
        ? {
            id: taskId,
            status: row.status,
            remotePlacement:
              row.placement === 'reserved' || row.placement === 'accepted' ? row.placement : null,
            dispatchId: typeof row.dispatch_id === 'string' ? row.dispatch_id : null
          }
        : null,
    coordinatorChanged: revision > 0 && Boolean(row.coordinator_changed),
    taskChanged: Boolean(row.task_changed)
  }
}

export function checkpointHistory(
  db: Database.Database,
  run: Pick<RunRow, 'id' | 'consumer_generation'>
) {
  const rows = db
    .prepare(
      `SELECT c.revision, c.saved_at AS savedAt, c.note, c.task_id AS taskId
     FROM runs r LEFT JOIN run_checkpoints c ON c.run_id = r.id
     WHERE r.id = ? AND r.consumer_generation = ?
     ORDER BY c.revision DESC LIMIT ?`
    )
    .all(run.id, run.consumer_generation, HISTORY_LIMIT)
  if (!rows.length) {
    throw changedCoordinator()
  }
  const history: RunCheckpoint[] = rows
    .filter((row) => row.revision !== null)
    .map((row) => ({
      revision: Number(row.revision),
      savedAt: String(row.savedAt),
      note: String(row.note),
      taskId: typeof row.taskId === 'string' ? row.taskId : null
    }))
  return { runId: run.id, history }
}

export function saveCheckpoint(
  db: Database.Database,
  run: Pick<RunRow, 'id' | 'consumer_generation'>,
  input: { ifRevision: number; note: string; taskId?: string }
) {
  return runLifecycleWriteTransaction(db, 'checkpoint_set', () => {
    const { revision: head } = showCheckpoint(db, run)
    if (head !== input.ifRevision) {
      throw new OrchestrationError(
        'checkpoint_conflict',
        'The checkpoint changed. Read it again before saving.',
        { effectsApplied: false, revision: head }
      )
    }
    const task = input.taskId
      ? db
          .prepare(
            `SELECT t.status, ${CURRENT_DISPATCH_ID} AS dispatchId, d.consumer_generation AS generation,
                   p.state AS placement, p.conversation_id, p.request_key
           FROM (SELECT ? AS run_id, ? AS task_id) c ${TASK_JOIN}
           WHERE t.id IS NOT NULL`
          )
          .get(run.id, input.taskId)
      : undefined
    if (input.taskId && !task) {
      throw new OrchestrationError('task_not_found', 'The linked task was not found in this Run.')
    }
    const revision = head + 1
    const savedAt = new Date().toISOString()
    db.prepare(
      `INSERT INTO run_checkpoints
        (run_id, revision, saved_at, note, coordinator_generation, task_id, task_status, dispatch_id, dispatch_generation,
         remote_placement, remote_conversation_id, remote_request_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      run.id,
      revision,
      savedAt,
      input.note,
      run.consumer_generation,
      input.taskId ?? null,
      task?.status ?? null,
      task?.dispatchId ?? null,
      task?.generation ?? null,
      task?.placement ?? null,
      task?.conversation_id ?? null,
      task?.request_key ?? null
    )
    // A recently saved handoff must outlive retirement scans started before the save.
    db.prepare("UPDATE runs SET updated_at = datetime('now') WHERE id = ?").run(run.id)
    if (revision > HISTORY_LIMIT) {
      db.prepare('DELETE FROM run_checkpoints WHERE run_id = ? AND revision <= ?').run(
        run.id,
        revision - HISTORY_LIMIT
      )
    }
    return { runId: run.id, revision, savedAt }
  })
}
