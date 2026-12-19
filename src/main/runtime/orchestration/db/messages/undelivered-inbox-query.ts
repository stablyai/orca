import type { MessageType } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { runOwnsDirectMessageSql } from '../runs/run-coordinator-mail-routing'

/** Exact SQL mirror of `isPassive` in `structured-mail-coalesce.ts`. */
export const PASSIVE_MAIL_SQL = `(
  type = 'status'
  AND priority = 'normal'
  AND substr(from_handle, 1, 5) <> 'orca:'
  AND (
    ((thread_id IS NULL OR thread_id = '') AND (reply_to IS NULL OR reply_to = ''))
    OR (
      reply_to IS NOT NULL
      AND reply_to <> ''
      AND CASE
        WHEN payload IS NOT NULL AND json_valid(payload) THEN
          json_type(payload) IS 'object'
          AND json_type(payload, '$.passive') IS 'true'
          AND json_type(payload, '$.requestId') IS 'text'
          AND json_extract(payload, '$.requestId') IS reply_to
          AND json_type(payload, '$.botAnswer') IS 'object'
        ELSE 0
      END
      AND EXISTS (
        SELECT 1 FROM bot_requests br
        WHERE br.message_id = messages.reply_to AND br.purpose = 'handoff'
      )
    )
  )
)`

export type UndeliveredInboxOptions = {
  excludeTypes?: readonly string[]
  excludeIds?: readonly string[]
  excludeRunOwnedDirect?: boolean
  excludePassive?: boolean
  newestFirst?: boolean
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
    ...(options?.excludePassive ? [`NOT ${PASSIVE_MAIL_SQL}`] : [])
  ]
  const params: (string | number)[] = [toHandle]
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
