import type { OrchestrationDb } from '../orchestration-db'
import { exposeUtcTimestamp } from '../utc-timestamp'

export type RecipientQueueStats = {
  unreadCount: number
  highUnreadCount: number
  oldestUnreadAgeSec: number | null
  oldestHighUnreadAgeSec: number | null
}

function ageSecFromSqliteTimestamp(raw: string | null, nowMs: number): number | null {
  if (!raw) {
    return null
  }
  const iso = exposeUtcTimestamp(raw)
  if (!iso) {
    return null
  }
  const parsedMs = Date.parse(iso)
  if (!Number.isFinite(parsedMs)) {
    return null
  }
  return Math.max(0, Math.floor((nowMs - parsedMs) / 1000))
}

/** Read current unread queue depth and oldest unread age for a mailbox using idx_inbox. */
export function getRecipientQueueStats(
  this: OrchestrationDb,
  toHandle: string
): RecipientQueueStats {
  const row = this.db
    .prepare(
      `SELECT
         COUNT(*) AS unread_count,
         COALESCE(SUM(CASE WHEN priority IN ('high', 'urgent') THEN 1 ELSE 0 END), 0) AS high_unread_count,
         MIN(created_at) AS oldest_created_at,
         MIN(CASE WHEN priority IN ('high', 'urgent') THEN created_at END) AS oldest_high_created_at
       FROM messages
       WHERE to_handle = ? AND read = 0 AND delivery_contract = 'current_delivery'`
    )
    .get(toHandle) as
    | {
        unread_count?: number
        high_unread_count?: number
        oldest_created_at?: string | null
        oldest_high_created_at?: string | null
      }
    | undefined
  const nowMs = Date.now()
  return {
    unreadCount: typeof row?.unread_count === 'number' ? row.unread_count : 0,
    highUnreadCount: typeof row?.high_unread_count === 'number' ? row.high_unread_count : 0,
    oldestUnreadAgeSec: ageSecFromSqliteTimestamp(row?.oldest_created_at ?? null, nowMs),
    oldestHighUnreadAgeSec: ageSecFromSqliteTimestamp(row?.oldest_high_created_at ?? null, nowMs)
  }
}

export type RecipientQueueStatsMethods = {
  getRecipientQueueStats: typeof getRecipientQueueStats
}

export function attachRecipientQueueStats(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, { getRecipientQueueStats })
}
