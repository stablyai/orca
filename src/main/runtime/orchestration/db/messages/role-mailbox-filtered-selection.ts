import type { MessageRow, MessageType } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { MESSAGE_COLUMN_LIST } from '../row-column-lists'
import { exposeMessageListTimestamps } from '../utc-timestamp'
import { compareMailQueuePosition, MAIL_PRIORITY_ORDER_SQL } from './message-priority-order'
import type { AudienceBucket, CachedAudienceEntry } from './audience-bucket'

export type AudienceDeliverySelection = {
  messageIds: string[]
  hasMore: boolean
}

export function filterUnreadMailboxMessageIds(
  db: OrchestrationDb,
  ids: readonly string[],
  mailboxHandle?: string
): Set<string> {
  if (ids.length === 0) {
    return new Set()
  }
  const handleClause = mailboxHandle === undefined ? '' : ' AND to_handle = ?'
  const bindings = mailboxHandle === undefined ? ids : [...ids, mailboxHandle]
  const rows = db.db
    .prepare(
      `SELECT id FROM messages INDEXED BY idx_messages_id WHERE id IN (${ids.map(() => '?').join(',')}) AND read = 0${handleClause}`
    )
    .all(...bindings)
  return new Set(rows.flatMap((row) => (typeof row?.id === 'string' ? [row.id] : [])))
}

export function loadMailboxMessagesByIds(
  db: OrchestrationDb,
  ids: readonly string[]
): MessageRow[] {
  if (ids.length === 0) {
    return []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MESSAGE_COLUMN_LIST names every column of MessageRow.
  const rows = db.db
    .prepare(
      `SELECT ${MESSAGE_COLUMN_LIST} FROM messages WHERE id IN (SELECT value FROM json_each(?))`
    )
    .all(JSON.stringify(ids)) as MessageRow[]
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
  // Priority picks the batch; within it, a later message supersedes an earlier one.
  return db.db
    .prepare(
      `SELECT id FROM (
         SELECT id, sequence FROM messages INDEXED BY idx_messages_unread_priority
         WHERE run_id = ? AND to_handle = ? AND read = 0
           AND delivery_contract = 'current_delivery'
         ORDER BY ${MAIL_PRIORITY_ORDER_SQL} LIMIT ?
       ) ORDER BY sequence`
    )
    .all(params.runId, params.mailboxHandle, limit)
    .flatMap((row) => (typeof row?.id === 'string' ? [row.id] : []))
}

export function* iterateTypedAudienceBucket(
  bucket: AudienceBucket,
  filterTypes: readonly MessageType[]
): Iterable<CachedAudienceEntry> {
  const unique = [...new Set(filterTypes)]
  if (unique.length === 1) {
    const typed = bucket.byType.get(unique[0]!)
    if (typed) {
      yield* typed.values()
    }
    return
  }
  const iterators = unique
    .map((type) => bucket.byType.get(type)?.values())
    .filter((iter): iter is MapIterator<CachedAudienceEntry> => iter !== undefined)
    .map((iter) => ({ iter, next: iter.next() }))
  for (;;) {
    let bestIndex = -1
    let best: CachedAudienceEntry | undefined
    for (let i = 0; i < iterators.length; i++) {
      const state = iterators[i]!
      if (!state.next.done && (!best || compareMailQueuePosition(state.next.value, best) < 0)) {
        best = state.next.value
        bestIndex = i
      }
    }
    if (bestIndex === -1) {
      return
    }
    const chosen = iterators[bestIndex]!
    if (!chosen.next.done) {
      yield chosen.next.value
    }
    chosen.next = chosen.iter.next()
  }
}
