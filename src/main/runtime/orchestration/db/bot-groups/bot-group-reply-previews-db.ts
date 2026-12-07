import type { OrchestrationDbConnection } from '../orchestration-db'

export type BotGroupReplyPreviewRow = {
  group_id: string
  sequence: number
  record: string
}

const BOT_GROUP_REPLY_PREVIEW_SQL = `SELECT post.group_id, post.sequence, post.record
  FROM json_each(?) missing
  JOIN bot_group_messages post ON post.group_id = missing.value
  WHERE coalesce(json_extract(post.record, '$.threadId'), '') = ''
    AND (EXISTS (SELECT 1 FROM json_each(post.record, '$.turns') turn
      WHERE json_type(post.record, turn.fullkey || '.reply') = 'text'
         OR json_type(post.record, turn.fullkey || '.answer') = 'text'
         OR json_type(post.record, turn.fullkey || '.frozenItems') = 'array')
      OR EXISTS (SELECT 1 FROM json_each(post.record, '$.remoteAsks') ask
        WHERE json_extract(post.record, ask.fullkey || '.reply.kind') = 'answer'))
  ORDER BY post.sequence DESC`

function isBotGroupReplyPreviewRow(row: unknown): row is BotGroupReplyPreviewRow {
  return (
    typeof row === 'object' &&
    row !== null &&
    'group_id' in row &&
    typeof row.group_id === 'string' &&
    'sequence' in row &&
    typeof row.sequence === 'number' &&
    'record' in row &&
    typeof row.record === 'string'
  )
}

/** Main-timeline posts for the requested groups that already hold a stored reply, peer answer,
 *  frozen transcript, or remote mail answer. Reads SQLite only (no session journal I/O). */
export function listBotGroupReplyPreviewRows(
  this: OrchestrationDbConnection,
  groupIds: readonly string[]
): BotGroupReplyPreviewRow[] {
  if (groupIds.length === 0) {
    return []
  }
  const rows: BotGroupReplyPreviewRow[] = []
  for (const row of this.db.prepare(BOT_GROUP_REPLY_PREVIEW_SQL).all(JSON.stringify(groupIds))) {
    if (isBotGroupReplyPreviewRow(row)) {
      rows.push(row)
    }
  }
  return rows
}
