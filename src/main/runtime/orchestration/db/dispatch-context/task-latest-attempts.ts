// Each Task's latest attempt, as a retry's admission reads it: the paired server's Dispatch its
// placement holds, else the newest local Dispatch in write order.
import type { OrchestrationDb } from '../orchestration-db'
import { exposeUtcTimestamp } from '../utc-timestamp'
import type { BotTaskLatestAttempt } from '../../../../../shared/bots/bot-chat-tree-shown'

const TASK_LATEST_ATTEMPTS_SQL = `
  SELECT t.value AS task_id,
    (SELECT p.dispatch_id FROM remote_placements p WHERE p.task_id = t.value) AS placed,
    l.id AS local_id, l.created_at AS local_created_at
  FROM json_each(?) t
  LEFT JOIN dispatch_contexts l ON l.rowid = (
    SELECT newest.rowid FROM dispatch_contexts newest WHERE newest.task_id = t.value
    ORDER BY newest.rowid DESC LIMIT 1)`

function text(row: object, key: string): string | null {
  const value: unknown = Reflect.get(row, key)
  return typeof value === 'string' ? value : null
}

function utcMs(value: string | null): number {
  const ms = value ? Date.parse(exposeUtcTimestamp(value) ?? value) : Number.NaN
  return Number.isFinite(ms) ? ms : 0
}

/** These Tasks' latest attempts; a Task with no attempt on record is left out. */
export function readTaskLatestAttempts(
  db: OrchestrationDb,
  taskIds: readonly string[]
): Map<string, BotTaskLatestAttempt> {
  const latest = new Map<string, BotTaskLatestAttempt>()
  if (taskIds.length === 0) {
    return latest
  }
  for (const row of db.db
    .prepare(TASK_LATEST_ATTEMPTS_SQL)
    .all(JSON.stringify([...new Set(taskIds)]))) {
    if (typeof row !== 'object' || row === null) {
      continue
    }
    const taskId = text(row, 'task_id')
    const localId = text(row, 'local_id')
    if (taskId) {
      latest.set(taskId, {
        placed: text(row, 'placed'),
        local: localId ? { id: localId, createdAt: utcMs(text(row, 'local_created_at')) } : null
      })
    }
  }
  return latest
}
