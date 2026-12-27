// Minimal indexed lookup for an owner comment's mail delivery status without loading message payload JSON.
import type { OrchestrationDbConnection } from '../orchestration-db'

export type BotItemCommentMailRow = { to_handle: string; read: number }

export function readBotItemCommentMailRow(
  connection: OrchestrationDbConnection,
  messageId: string
): BotItemCommentMailRow | null {
  const row = connection.db
    .prepare('SELECT to_handle, read FROM messages WHERE id = ?')
    .get(messageId)
  if (!row || typeof row.to_handle !== 'string') {
    return null
  }
  return { to_handle: row.to_handle, read: Number(row.read ?? 0) }
}
