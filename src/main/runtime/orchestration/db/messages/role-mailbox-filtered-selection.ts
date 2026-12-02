import type { MessageType } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'

export type AudienceDeliverySelection = {
  messageIds: string[]
  hasMore: boolean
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
