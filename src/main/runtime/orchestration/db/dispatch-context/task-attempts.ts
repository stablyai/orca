// Every attempt of each Task, here and on paired servers, with only the order Orca itself records:
// local Dispatches in write order (getDispatchContext's ORDER BY rowid, which retry admission uses)
// and the retry each one followed; the home's server records in the order it first recorded them,
// and the server attempt the Task's placement holds (currentRemoteAttempt's). No clock is read.
import type { OrchestrationDb } from '../orchestration-db'
import type { BotTaskAttempts } from '../../../../../shared/bots/bot-chat-tree-shown'

// A Task has a few attempts; each half reads through its task_id index, the placement by its key.
const TASK_ATTEMPTS_SQL = `
  SELECT t.value AS task_id, 'local' AS kind, l.id AS id, l.rowid AS seq,
    l.retry_of_dispatch_id AS retry_of, l.assignee_orca_session_id AS session
  FROM json_each(?1) t JOIN dispatch_contexts l ON l.task_id = t.value
  UNION ALL
  SELECT t.value, 'remote', rd.dispatch_id, rd.rowid, NULL, NULL
  FROM json_each(?1) t JOIN remote_dispatches rd ON rd.task_id = t.value
  UNION ALL
  SELECT t.value, 'placed', p.dispatch_id, NULL, NULL, NULL
  FROM json_each(?1) t JOIN remote_placements p ON p.task_id = t.value
  WHERE p.dispatch_id IS NOT NULL`

function text(row: object, key: string): string | null {
  const value: unknown = Reflect.get(row, key)
  return typeof value === 'string' ? value : null
}

function count(row: object, key: string): number | null {
  const value: unknown = Reflect.get(row, key)
  return typeof value === 'number' || typeof value === 'bigint' ? Number(value) : null
}

type Building = {
  placed: string | null
  local: BotTaskAttempts['local'][number][]
  remote: BotTaskAttempts['remote'][number][]
}

/** These Tasks' attempts by Task; a Task with none on record is left out. */
export function readTaskAttempts(
  db: OrchestrationDb,
  taskIds: readonly string[]
): Map<string, BotTaskAttempts> {
  const attempts = new Map<string, Building>()
  if (taskIds.length === 0) {
    return attempts
  }
  const rows = db.db.prepare(TASK_ATTEMPTS_SQL).all(JSON.stringify([...new Set(taskIds)]))
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) {
      continue
    }
    const taskId = text(row, 'task_id')
    const id = text(row, 'id')
    if (!taskId || !id) {
      continue
    }
    const task = attempts.get(taskId) ?? { placed: null, local: [], remote: [] }
    attempts.set(taskId, task)
    const seq = count(row, 'seq')
    const kind = text(row, 'kind')
    if (kind === 'placed') {
      task.placed = id
    } else if (kind === 'remote' && seq !== null) {
      task.remote.push({ id, seq })
    } else if (kind === 'local' && seq !== null) {
      const retryOf = text(row, 'retry_of')
      const session = text(row, 'session')
      task.local.push({
        id,
        seq,
        ...(retryOf ? { retryOf } : {}),
        ...(session ? { workerSessionId: session } : {})
      })
    }
  }
  return attempts
}
