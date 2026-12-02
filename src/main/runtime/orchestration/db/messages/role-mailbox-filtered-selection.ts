import type { MessageRow, MessageType } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { ORCHESTRATION_DELIVERY_BATCH_LIMIT } from './mailbox-routing-page'

/** Page through unread Run/role mailbox rows in sequence order, keeping only audience-matching rows. */
export function selectFilteredMailboxMessageIds(
  db: OrchestrationDb,
  params: {
    runId: string
    mailboxHandle: string
    limit: number
    wakeTypes?: MessageType[]
    filterMessages: (messages: readonly MessageRow[]) => MessageRow[]
  }
): string[] {
  const selected: MessageRow[] = []
  let afterSequence = -1
  let wakeTypeMatched = !params.wakeTypes?.length
  const wakeTypeSet = params.wakeTypes?.length ? new Set(params.wakeTypes) : undefined
  const pageStmt = db.db.prepare(
    `SELECT * FROM messages
     WHERE run_id = ? AND to_handle = ? AND read = 0
       AND delivery_contract = 'current_delivery'
       AND sequence > ?
     ORDER BY sequence ASC LIMIT ?`
  )
  for (;;) {
    const page = pageStmt.all(
      params.runId,
      params.mailboxHandle,
      afterSequence,
      ORCHESTRATION_DELIVERY_BATCH_LIMIT
    ) as MessageRow[]
    if (page.length === 0) {
      break
    }
    afterSequence = page.at(-1)!.sequence
    for (const message of params.filterMessages(page)) {
      if (wakeTypeSet?.has(message.type)) {
        wakeTypeMatched = true
      }
      if (selected.length < params.limit) {
        selected.push(message)
      }
    }
    if (selected.length >= params.limit && wakeTypeMatched) {
      break
    }
    if (page.length < ORCHESTRATION_DELIVERY_BATCH_LIMIT) {
      break
    }
  }
  return wakeTypeMatched ? selected.map((message) => message.id) : []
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
