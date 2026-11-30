// Each Task's attempts as a retry's admission orders them: the paired server's Dispatch its placement
// holds is the newest, else the local Dispatches in write order (getDispatchContext's ORDER BY rowid).
// Sharing that order keeps this list in step with which attempt Orca lets a retry follow; a VACUUM
// copies rows in rowid order, so the order between a Task's attempts survives one.
import type { OrchestrationDb } from '../orchestration-db'
import type {
  BotTaskAttempt,
  BotTaskAttempts
} from '../../../../../shared/bots/bot-chat-tree-shown'

// A Task has a few attempts (the circuit breaker stops it at three failures), each read through
// idx_dispatch_task; remote_placements is keyed by the Task.
const TASK_ATTEMPTS_SQL = `
  SELECT t.value AS task_id,
    EXISTS (SELECT 1 FROM remote_placements p WHERE p.task_id = t.value) AS has_placement,
    (SELECT p.dispatch_id FROM remote_placements p WHERE p.task_id = t.value) AS placed,
    l.id AS local_id, l.assignee_orca_session_id AS local_session
  FROM json_each(?) t
  LEFT JOIN dispatch_contexts l ON l.task_id = t.value
  ORDER BY t.value, l.rowid`

function text(row: object, key: string): string | null {
  const value: unknown = Reflect.get(row, key)
  return typeof value === 'string' ? value : null
}

/** These Tasks' attempts; a Task with no record is left out. */
export function readTaskAttempts(
  db: OrchestrationDb,
  taskIds: readonly string[]
): Map<string, BotTaskAttempts> {
  const attempts = new Map<
    string,
    { placement: BotTaskAttempts['placement']; local: BotTaskAttempt[] }
  >()
  if (taskIds.length === 0) {
    return attempts
  }
  const rows = db.db.prepare(TASK_ATTEMPTS_SQL).all(JSON.stringify([...new Set(taskIds)]))
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) {
      continue
    }
    const taskId = text(row, 'task_id')
    if (!taskId) {
      continue
    }
    let entry = attempts.get(taskId)
    if (!entry) {
      entry = {
        placement: Reflect.get(row, 'has_placement') ? { dispatchId: text(row, 'placed') } : null,
        local: []
      }
      attempts.set(taskId, entry)
    }
    const localId = text(row, 'local_id')
    if (localId) {
      const workerSessionId = text(row, 'local_session')
      entry.local.push({ id: localId, ...(workerSessionId ? { workerSessionId } : {}) })
    }
  }
  return attempts
}
