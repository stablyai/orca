import type { MessageRow, MessageType } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { exposeMessageListTimestamps } from '../utc-timestamp'

export type AudienceDeliverySelection = {
  messageIds: string[]
  hasMore: boolean
}

export function filterUnreadMailboxMessageIds(
  db: OrchestrationDb,
  ids: readonly string[]
): Set<string> {
  if (ids.length === 0) {
    return new Set()
  }
  const rows = db.db
    .prepare(`SELECT id FROM messages WHERE id IN (${ids.map(() => '?').join(',')}) AND read = 0`)
    .all(...ids) as { id: string }[]
  return new Set(rows.map((row) => row.id))
}

export function loadMailboxMessagesByIds(
  db: OrchestrationDb,
  ids: readonly string[]
): MessageRow[] {
  if (ids.length === 0) {
    return []
  }
  const rows = db.db
    .prepare(`SELECT * FROM messages WHERE id IN (${ids.map(() => '?').join(',')})`)
    .all(...ids) as MessageRow[]
  const byId = new Map(rows.map((row) => [row.id, row]))
  return exposeMessageListTimestamps(
    ids.map((id) => byId.get(id)).filter((row): row is MessageRow => row !== undefined)
  )
}

export function selectUnfilteredMailboxMessageIds(
  db: OrchestrationDb,
  params: { runId: string; mailboxHandle: string; wakeTypes?: MessageType[] },
  limit: number
): string[] {
  if (params.wakeTypes?.length) {
    const placeholders = params.wakeTypes.map(() => '?').join(',')
    const matching = db.db
      .prepare(
        `SELECT 1 FROM messages
         WHERE run_id = ? AND to_handle = ? AND read = 0
           AND delivery_contract = 'current_delivery'
           AND type IN (${placeholders}) LIMIT 1`
      )
      .get(params.runId, params.mailboxHandle, ...params.wakeTypes)
    if (!matching) {
      return []
    }
  }
  return db.db
    .prepare(
      `SELECT id FROM messages
       WHERE run_id = ? AND to_handle = ? AND read = 0
         AND delivery_contract = 'current_delivery'
       ORDER BY sequence ASC LIMIT ?`
    )
    .all(params.runId, params.mailboxHandle, limit)
    .flatMap((row) => (typeof row?.id === 'string' ? [row.id] : []))
}
