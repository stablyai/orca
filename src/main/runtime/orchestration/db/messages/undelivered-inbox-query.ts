import type { MessageType } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { runOwnsDirectMessageSql } from '../runs/run-coordinator-mail-routing'

/** Exact SQL mirror of `isPassive` in `structured-mail-coalesce.ts` (NULL-safe and short-circuiting). */
export const PASSIVE_MAIL_SQL =
  "(type = 'status' AND priority = 'normal' AND CASE WHEN payload IS NOT NULL AND json_valid(payload) THEN json_type(payload, '$.passive') IS 'true' AND (json_type(payload, '$.botRequest') IS 'object' OR from_handle = 'orca:items') ELSE 0 END)"

export type UndeliveredInboxOptions = {
  excludeTypes?: readonly string[]
  excludeIds?: readonly string[]
  excludeRunOwnedDirect?: boolean
  excludePassive?: boolean
  afterSequence?: number
  newestFirst?: boolean
  limit?: number
}

const RESERVED_ESCALATION_SQL = `(type = 'escalation' AND EXISTS (
  SELECT 1 FROM structured_mail_sends
  WHERE mailbox_handle = messages.to_handle AND message_id = messages.id
))`

export function undeliveredInboxQuery(
  toHandle: string,
  types?: MessageType[],
  options?: UndeliveredInboxOptions
) {
  const conditions = [
    'to_handle = ?',
    'read = 0',
    'delivered_at IS NULL',
    'pointer_enter_pending = 0',
    "delivery_contract = 'current_delivery'",
    `NOT ${RESERVED_ESCALATION_SQL}`,
    ...(options?.excludeRunOwnedDirect ? [`NOT ${runOwnsDirectMessageSql('messages')}`] : []),
    ...(options?.excludePassive ? [`NOT ${PASSIVE_MAIL_SQL}`] : [])
  ]
  const params: (string | number)[] = [toHandle]
  if (options?.afterSequence !== undefined && options.afterSequence > 0) {
    conditions.push('sequence > ?')
    params.push(options.afterSequence)
  }
  if (types?.length) {
    conditions.push(`type IN (${types.map(() => '?').join(',')})`)
    params.push(...types)
  }
  if (options?.excludeTypes?.length) {
    conditions.push(`type NOT IN (${options.excludeTypes.map(() => '?').join(',')})`)
    params.push(...options.excludeTypes)
  }
  if (options?.excludeIds?.length) {
    conditions.push(`id NOT IN (${options.excludeIds.map(() => '?').join(',')})`)
    params.push(...options.excludeIds)
  }
  const limitSql = options?.limit === undefined ? '' : ' LIMIT ?'
  if (options?.limit !== undefined) {
    params.push(Math.max(1, Math.floor(options.limit)))
  }
  return {
    sql: `FROM messages WHERE ${conditions.join(' AND ')} ORDER BY sequence${options?.newestFirst ? ' DESC' : ''}${limitSql}`,
    params
  }
}

/** Selects only deliverable message IDs, avoiding body/payload hydration on boolean wake checks. */
export function selectUndeliveredUnreadMessageIds(
  db: OrchestrationDb,
  toHandle: string,
  options?: UndeliveredInboxOptions
): string[] {
  const query = undeliveredInboxQuery(toHandle, undefined, options)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects only the messages.id TEXT column.
  const rows = db.db.prepare(`SELECT id ${query.sql}`).all(...query.params) as { id: string }[]
  return rows.map((row) => row.id)
}

/** Whether this mailbox has any deliverable unread waking mail (optionally after `afterSequence`),
 *  ordered newest-first with `LIMIT 1` using the same eligibility rules as selection. */
export function hasWakingUnread(
  db: OrchestrationDb,
  mailboxHandle: string,
  excludeTypes: readonly string[] = [],
  afterSequence = 0
): boolean {
  const excludeIds = db.getOutstandingMailboxDelivery?.(mailboxHandle)?.messageIds
  const opts = {
    excludeIds,
    excludeTypes,
    afterSequence,
    excludePassive: true,
    newestFirst: true,
    limit: 1
  }
  const q = undeliveredInboxQuery(mailboxHandle, undefined, opts)
  return Boolean(db.db.prepare(`SELECT 1 ${q.sql}`).get(...q.params))
}

const notIn = (col: string, vals: readonly string[]) =>
  vals.length ? `AND ${col} NOT IN (${vals.map(() => '?').join(',')})` : ''

/** Incremental waking-mail scan after `after` via `idx_messages_undelivered_inbox`:
 *  visits only rows past `after` and advances `through` to the newest scanned sequence. */
export function scanPassiveUnread(
  db: OrchestrationDb,
  mailbox: string,
  after: number,
  excludeTypes: readonly string[]
): { waking: boolean; through: number } {
  const held = db.getOutstandingMailboxDelivery?.(mailbox)?.messageIds ?? []
  const waking = `pointer_enter_pending = 0 AND delivery_contract = 'current_delivery' AND NOT ${RESERVED_ESCALATION_SQL} ${notIn('type', excludeTypes)} ${notIn('id', held)} AND NOT ${PASSIVE_MAIL_SQL}`
  const sql = `SELECT MAX(sequence) AS through, MAX(CASE WHEN ${waking} THEN 1 ELSE 0 END) AS waking FROM messages WHERE to_handle = ? AND read = 0 AND delivered_at IS NULL AND sequence > ?`
  const row = db.db.prepare(sql).get(...excludeTypes, ...held, mailbox, after)
  if (Number(row?.waking ?? 0) === 1) {
    return { waking: true, through: after }
  }
  return { waking: false, through: Math.max(after, Number(row?.through ?? after)) }
}

/** O(1) exclusion/hold fingerprint for parked passive cursors: changes when exclusions or holds change. */
export function passiveExclusionKey(
  db: OrchestrationDb,
  mailbox: string,
  excludeTypes: readonly string[]
): string {
  const held = db.getOutstandingMailboxDelivery?.(mailbox)?.messageIds ?? []
  const row = db.db
    .prepare(
      'SELECT (SELECT GROUP_CONCAT(sequence) FROM (SELECT sequence FROM messages WHERE to_handle = ? AND read = 0 AND pointer_enter_pending > 0 ORDER BY sequence)) AS pe, (SELECT GROUP_CONCAT(message_id) FROM (SELECT message_id FROM structured_mail_sends WHERE mailbox_handle = ? ORDER BY message_id)) AS rs'
    )
    .get(mailbox, mailbox)
  return `${[...excludeTypes].toSorted().join(',')}\0${[...held].toSorted().join(',')}\0${typeof row?.pe === 'string' ? row.pe : ''}\0${typeof row?.rs === 'string' ? row.rs : ''}`
}

/** O(1) latest undelivered unread sequence for a parked mailbox via `idx_messages_undelivered_inbox`. */
export const latestPassiveCursor = (db: OrchestrationDb, mailbox: string) =>
  Number(
    db.db
      .prepare(
        'SELECT COALESCE(MAX(sequence), 0) AS through FROM messages WHERE to_handle = ? AND read = 0 AND delivered_at IS NULL'
      )
      .get(mailbox)?.through ?? 0
  )
