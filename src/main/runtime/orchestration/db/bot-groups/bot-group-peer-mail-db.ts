import type { OrchestrationDbConnection } from '../orchestration-db'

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
