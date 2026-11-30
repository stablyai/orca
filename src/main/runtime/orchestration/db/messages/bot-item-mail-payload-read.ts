import { BOT_ITEM_MAIL_SENDER } from '../../../../../shared/bots/bot-item-mail-sender'
import { botItemMailPayloadUids } from '../../../../../shared/bots/bot-item-owner'
import type { OrchestrationDbConnection } from '../orchestration-db'

/** Batch-read and extract legacy item-mail UIDs off the runtime thread so full payloads never cross postMessage. */
export function readBotItemMailUids(
  connection: OrchestrationDbConnection,
  messageIds: readonly string[]
): Record<string, string[]> {
  if (messageIds.length === 0) {
    return {}
  }
  const placeholders = messageIds.map(() => '?').join(', ')
  const rows = connection.db
    .prepare(`SELECT id, payload FROM messages WHERE id IN (${placeholders}) AND from_handle = ?`)
    .all(...messageIds, BOT_ITEM_MAIL_SENDER)
  const result: Record<string, string[]> = {}
  for (const row of rows) {
    if (row && typeof row === 'object' && 'id' in row && typeof row.id === 'string') {
      const payload = 'payload' in row && typeof row.payload === 'string' ? row.payload : null
      const uids = botItemMailPayloadUids(payload)
      if (uids.length > 0) {
        result[row.id] = uids
      }
    }
  }
  return result
}
