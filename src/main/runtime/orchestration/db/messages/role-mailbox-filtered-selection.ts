import type { MessageRow, MessageType } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { exposeMessageListTimestamps } from '../utc-timestamp'
import type { AudienceBucket, CachedAudienceEntry } from './run-mailbox-audience-cache'
import { readSteerableTerminalMail } from './terminal-mail-steering'
import { ORCHESTRATION_DELIVERY_BATCH_LIMIT } from './mailbox-routing-page'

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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over messages returns the MessageRow schema shape.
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
  const { runId, mailboxHandle } = params
  const select = (count: number, type?: MessageType) => {
    const index =
      type === undefined
        ? 'idx_messages_unread_current_inbox'
        : 'idx_messages_unread_current_run_type'
    const clause = type === undefined ? '' : ' AND type = ?'
    const statement = db.db.prepare(`
      SELECT id, sequence, terminal_idle_mailbox FROM messages INDEXED BY ${index}
      WHERE run_id = ? AND to_handle = ? AND sequence > ? AND read = 0
        AND delivery_contract = 'current_delivery'${clause}
      ORDER BY sequence LIMIT ?
    `)
    return readSteerableTerminalMail(
      db.db,
      mailboxHandle,
      () => JSON.stringify(['role', runId, type]),
      (after) =>
        statement.all(runId, mailboxHandle, after, ...(type === undefined ? [] : [type]), count)
    )
  }
  if (params.wakeTypes?.length && !params.wakeTypes.some((type) => select(1, type).length > 0)) {
    return []
  }
  return select(limit).flatMap((row) => (typeof row?.id === 'string' ? [row.id] : []))
}

export function peekSteerableMailboxMessages(
  db: OrchestrationDb,
  mailbox: string,
  where: string,
  types: readonly MessageType[]
): MessageRow[] {
  const statement = db.db.prepare(`
    SELECT id, sequence, terminal_idle_mailbox FROM messages INDEXED BY idx_messages_unread_current_inbox
    WHERE to_handle = ? AND sequence > ? AND read = 0 AND delivery_contract = 'current_delivery'${where}
    ORDER BY sequence LIMIT ?
  `)
  const messages: MessageRow[] = []
  let after = 0
  for (;;) {
    const page = readSteerableTerminalMail(
      db.db,
      mailbox,
      () => JSON.stringify(['worker-peek', where, types, after]),
      (sequence) => statement.all(mailbox, sequence, ...types, ORCHESTRATION_DELIVERY_BATCH_LIMIT),
      after
    )
    const last = page.at(-1)?.sequence
    if (typeof last !== 'number') {
      return messages
    }
    messages.push(
      ...loadMailboxMessagesByIds(
        db,
        page.flatMap((row) => (typeof row.id === 'string' ? [row.id] : []))
      )
    )
    after = last
  }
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
    let bestSeq = Number.POSITIVE_INFINITY
    for (let i = 0; i < iterators.length; i++) {
      const state = iterators[i]!
      if (!state.next.done && state.next.value.sequence < bestSeq) {
        bestSeq = state.next.value.sequence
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
