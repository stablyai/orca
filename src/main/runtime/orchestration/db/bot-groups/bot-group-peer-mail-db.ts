import { botGroupRoomMailAddress } from '../../../../../shared/bots/bot-group-room-mail'
import type { OrchestrationDb, OrchestrationDbConnection } from '../orchestration-db'
import type { MessageRow } from '../orchestration-records'
import { MESSAGE_COLUMN_LIST } from '../row-column-lists'

const ALIASED_MESSAGE_COLUMNS = MESSAGE_COLUMN_LIST.split(', ')
  .map((column) => `m.${column}`)
  .join(', ')

export function bindBotGroupPeerMail(
  this: OrchestrationDbConnection,
  messageId: string,
  operationId: string
): void {
  this.db
    .prepare(
      'INSERT OR IGNORE INTO bot_group_peer_mail_operations(message_id, operation_id) VALUES (?, ?)'
    )
    .run(messageId, operationId)
}

export function getBotGroupPeerMailOperation(
  this: OrchestrationDbConnection,
  messageId: string
): string | null {
  const row = this.db
    .prepare('SELECT operation_id FROM bot_group_peer_mail_operations WHERE message_id = ?')
    .get(messageId)
  return row ? String(row.operation_id) : null
}

export function listBotGroupRemoteAnswerMessages(
  this: OrchestrationDb,
  address: string,
  environmentId: string,
  requestId: string
): MessageRow[] {
  // Explicit column list enables SyncDatabase statement caching across repeated ask lookups.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ALIASED_MESSAGE_COLUMNS projects every MessageRow column.
  return this.db
    .prepare(
      `SELECT ${ALIASED_MESSAGE_COLUMNS} FROM messages m
       JOIN peer_mail_messages p ON p.message_id = m.id
       JOIN peer_mail_conversations c ON c.conversation_id = p.conversation_id
       WHERE c.role = 'home' AND c.local_party = ? AND c.environment_id = ?
         AND m.to_handle = ? AND m.thread_id = ?
       ORDER BY m.sequence`
    )
    .all(address, environmentId, address, requestId) as MessageRow[]
}

export function listBotGroupIdsWithUnreadRoomMail(this: OrchestrationDb): string[] {
  const unread = this.db.prepare('SELECT 1 FROM messages WHERE to_handle = ? AND read = 0 LIMIT 1')
  const groupIds: string[] = []
  for (const row of this.db.prepare('SELECT id FROM bot_groups').all()) {
    const groupId = String(row.id)
    if (unread.get(botGroupRoomMailAddress(groupId))) {
      groupIds.push(groupId)
    }
  }
  return groupIds
}
