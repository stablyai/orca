import type { OrchestrationDbConnection } from '../orchestration-db'

export type BotItemMailPayloadRow = {
  from_handle: string
  payload: string | null
}

/** Batch-read orchestration message headers/payloads for legacy item-mail owner recovery off main. */
export function readBotItemMailPayloads(
  connection: OrchestrationDbConnection,
  messageIds: readonly string[]
): Record<string, BotItemMailPayloadRow> {
  if (messageIds.length === 0) {
    return {}
  }
  const placeholders = messageIds.map(() => '?').join(', ')
  const rows = connection.db
    .prepare(`SELECT id, from_handle, payload FROM messages WHERE id IN (${placeholders})`)
    .all(...messageIds)
  const result: Record<string, BotItemMailPayloadRow> = {}
  for (const row of rows) {
    if (
      row &&
      typeof row === 'object' &&
      'id' in row &&
      'from_handle' in row &&
      typeof row.id === 'string' &&
      typeof row.from_handle === 'string'
    ) {
      const payload = 'payload' in row && typeof row.payload === 'string' ? row.payload : null
      result[row.id] = { from_handle: row.from_handle, payload }
    }
  }
  return result
}
