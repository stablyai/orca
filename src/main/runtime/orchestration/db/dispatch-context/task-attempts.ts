// Every local attempt of each Task, with only the order Orca records: write order (getDispatchContext's
// ORDER BY rowid, which retry admission uses) and the attempt each one retried. No clock is read.
import type { OrchestrationDb } from '../orchestration-db'
import type { BotTaskAttempts } from '../../../../../shared/bots/bot-chat-tree-shown'

// A Task has a few attempts, read through idx_dispatch_task.
const TASK_ATTEMPTS_SQL = `
  SELECT t.value AS task_id, l.id AS id, l.rowid AS seq,
    l.retry_of_dispatch_id AS retry_of, l.assignee_orca_session_id AS session
  FROM json_each(?) t JOIN dispatch_contexts l ON l.task_id = t.value`

function text(row: object, key: string): string | null {
  const value: unknown = Reflect.get(row, key)
  return typeof value === 'string' ? value : null
}

function count(row: object, key: string): number | null {
  const value: unknown = Reflect.get(row, key)
  return typeof value === 'number' || typeof value === 'bigint' ? Number(value) : null
}

type Building = { local: BotTaskAttempts['local'][number][] }

/** These Tasks' local attempts by Task; a Task with none on record is left out. */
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
    const seq = count(row, 'seq')
    if (!taskId || !id || seq === null) {
      continue
    }
    const task = attempts.get(taskId) ?? { local: [] }
    attempts.set(taskId, task)
    const retryOf = text(row, 'retry_of')
    const session = text(row, 'session')
    task.local.push({
      id,
      seq,
      ...(retryOf ? { retryOf } : {}),
      ...(session ? { workerSessionId: session } : {})
    })
  }
  return attempts
}
