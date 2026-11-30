// Every attempt of each Task, here and on paired servers, with what orders them: local Dispatches by
// write order (getDispatchContext's ORDER BY rowid, which retry admission uses), and every attempt by
// when it was created. Creation times never move with later status updates.
import type { OrchestrationDb } from '../orchestration-db'
import type { BotTaskAttempt } from '../../../../../shared/bots/bot-chat-tree-shown'
import { exposeUtcTimestamp } from '../utc-timestamp'

// A Task has a few attempts; both halves read through their task_id index.
const TASK_ATTEMPTS_SQL = `
  SELECT t.value AS task_id, l.id AS id, l.created_at AS created_at,
    l.assignee_orca_session_id AS session, l.rowid AS seq
  FROM json_each(?1) t JOIN dispatch_contexts l ON l.task_id = t.value
  UNION ALL
  SELECT t.value AS task_id, rd.dispatch_id AS id, rd.created_at AS created_at,
    NULL AS session, NULL AS seq
  FROM json_each(?1) t JOIN remote_dispatches rd ON rd.task_id = t.value`

function text(row: object, key: string): string | null {
  const value: unknown = Reflect.get(row, key)
  return typeof value === 'string' ? value : null
}

function utcMs(value: string | null): number | null {
  const ms = value ? Date.parse(exposeUtcTimestamp(value) ?? value) : Number.NaN
  return Number.isFinite(ms) ? ms : null
}

/** These Tasks' attempts by Task; a Task with none on record is left out. */
export function readTaskAttempts(
  db: OrchestrationDb,
  taskIds: readonly string[]
): Map<string, BotTaskAttempt[]> {
  const attempts = new Map<string, BotTaskAttempt[]>()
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
    const seq: unknown = Reflect.get(row, 'seq')
    const session = text(row, 'session')
    const list = attempts.get(taskId) ?? []
    list.push({
      id,
      createdAt: utcMs(text(row, 'created_at')),
      ...(typeof seq === 'number' || typeof seq === 'bigint' ? { seq: Number(seq) } : {}),
      ...(session ? { workerSessionId: session } : {})
    })
    attempts.set(taskId, list)
  }
  return attempts
}
