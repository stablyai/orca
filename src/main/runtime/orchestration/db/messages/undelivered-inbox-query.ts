import type { MessageRow, MessageType } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { BOT_QUESTION_REMINDER_ID_PREFIX } from '../bot-requests/bot-question-reminder-id'
import { runOwnsDirectMessageSql } from '../runs/run-coordinator-mail-routing'
import {
  MAIL_PRIORITY_ORDER_SQL,
  mailQueuedAfter,
  type MailQueuePosition
} from './message-priority-order'

const URGENT_MAIL_SQL = "(type IN ('escalation', 'question') OR priority = 'urgent')"

export type UndeliveredInboxOptions = {
  excludeTypes?: readonly string[]
  excludeIds?: readonly string[]
  excludeRunOwnedDirect?: boolean
  excludeQuestionReminders?: boolean
  /** Only mail that goes in while the agent writes its answer. */
  urgentOnly?: boolean
  /** By sequence alone, for a high-water probe. */
  newestFirst?: boolean
  after?: MailQueuePosition
  limit?: number
}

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
    `(type <> 'escalation' OR NOT EXISTS (
      SELECT 1 FROM structured_mail_sends
      WHERE mailbox_handle = messages.to_handle AND message_id = messages.id
    ))`,
    ...(options?.excludeRunOwnedDirect ? [`NOT ${runOwnsDirectMessageSql('messages')}`] : []),
    ...(options?.excludeQuestionReminders
      ? [`id NOT GLOB '${BOT_QUESTION_REMINDER_ID_PREFIX}*'`]
      : [])
  ]
  const params: (string | number)[] = [toHandle]
  if (types?.length) {
    conditions.push(`type IN (${types.map(() => '?').join(',')})`)
    params.push(...types)
  }
  if (options?.urgentOnly) {
    conditions.push(URGENT_MAIL_SQL)
  }
  if (options?.excludeTypes?.length) {
    conditions.push(`type NOT IN (${options.excludeTypes.map(() => '?').join(',')})`)
    params.push(...options.excludeTypes)
  }
  if (options?.excludeIds?.length) {
    conditions.push(`id NOT IN (${options.excludeIds.map(() => '?').join(',')})`)
    params.push(...options.excludeIds)
  }
  if (options?.after) {
    const after = mailQueuedAfter(options.after)
    conditions.push(after.sql)
    params.push(...after.params)
  }
  const limitSql = options?.limit === undefined ? '' : ' LIMIT ?'
  if (options?.limit !== undefined) {
    params.push(Math.max(1, Math.floor(options.limit)))
  }
  if (options?.newestFirst) {
    return {
      sql: `FROM messages WHERE ${conditions.join(' AND ')} ORDER BY sequence DESC${limitSql}`,
      params
    }
  }
  // Named: the planner prefers idx_messages_unread_priority, which walks all delivered unread mail.
  const index = types?.length
    ? 'idx_messages_unread_current_inbox_type'
    : 'idx_messages_undelivered_priority'
  return {
    sql: `FROM messages INDEXED BY ${index} WHERE ${conditions.join(' AND ')} ORDER BY ${MAIL_PRIORITY_ORDER_SQL}${limitSql}`,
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

/** What decides whose mail a message is. */
export type MailOwnershipRow = Pick<
  MessageRow,
  'id' | 'sequence' | 'priority' | 'thread_id' | 'from_handle' | 'reply_to'
>

/** Selects mail for an ownership decision, without the bodies of mail its owner may hold. */
export function selectUndeliveredMailOwnership(
  db: OrchestrationDb,
  toHandle: string,
  types?: MessageType[],
  options?: UndeliveredInboxOptions
): MailOwnershipRow[] {
  const query = undeliveredInboxQuery(toHandle, types, options)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects exactly the MailOwnershipRow columns.
  return db.db
    .prepare(`SELECT id, sequence, priority, thread_id, from_handle, reply_to ${query.sql}`)
    .all(...query.params) as MailOwnershipRow[]
}
