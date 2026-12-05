import type { MessageType } from '../orchestration-records'
import { runOwnsDirectMessageSql } from '../runs/run-coordinator-mail-routing'

export const UNDELIVERED_UNREAD_MAIL_SQL = `read = 0 AND delivered_at IS NULL
  AND pointer_enter_pending = 0 AND delivery_contract = 'current_delivery'`

export type UndeliveredInboxOptions = {
  excludeTypes?: readonly string[]
  excludeIds?: readonly string[]
  excludeRunOwnedDirect?: boolean
  newestFirst?: boolean
  afterSequence?: number
  limit?: number
}

export function undeliveredInboxQuery(
  toHandle: string,
  types?: MessageType[],
  options?: UndeliveredInboxOptions
) {
  const conditions = [
    'to_handle = ?',
    UNDELIVERED_UNREAD_MAIL_SQL,
    `(type <> 'escalation' OR NOT EXISTS (
      SELECT 1 FROM structured_mail_sends
      WHERE mailbox_handle = messages.to_handle AND message_id = messages.id
    ))`,
    ...(options?.excludeRunOwnedDirect ? [`NOT ${runOwnsDirectMessageSql('messages')}`] : [])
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
  if (options?.afterSequence !== undefined) {
    conditions.push('sequence > ?')
    params.push(options.afterSequence)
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
