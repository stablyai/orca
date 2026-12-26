import type { MessagePriority } from '../orchestration-records'

export const MAIL_PRIORITY_RANK: Record<MessagePriority, number> = { urgent: 0, high: 1, normal: 2 }

/** The priority indexes are keyed by this exact expression; a different spelling sorts the mailbox. */
export const MAIL_PRIORITY_RANK_SQL =
  "CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 ELSE 2 END"

/** Urgent mail first, then high, then normal, oldest first within each. */
export const MAIL_PRIORITY_ORDER_SQL = `${MAIL_PRIORITY_RANK_SQL}, sequence`

export type MailQueuePosition = { priority: MessagePriority; sequence: number }

/** The same order as MAIL_PRIORITY_ORDER_SQL. */
export function compareMailQueuePosition(a: MailQueuePosition, b: MailQueuePosition): number {
  return MAIL_PRIORITY_RANK[a.priority] - MAIL_PRIORITY_RANK[b.priority] || a.sequence - b.sequence
}

/** Mail queued after `position`, for the page that follows it. */
export function mailQueuedAfter(position: MailQueuePosition): { sql: string; params: number[] } {
  const params = [MAIL_PRIORITY_RANK[position.priority], position.sequence]
  // Normal mail is last, so its pages can seek; SQLite never seeks an expression index by row value.
  return position.priority === 'normal'
    ? { sql: `${MAIL_PRIORITY_RANK_SQL} = ? AND sequence > ?`, params }
    : { sql: `(${MAIL_PRIORITY_RANK_SQL}, sequence) > (?, ?)`, params }
}
