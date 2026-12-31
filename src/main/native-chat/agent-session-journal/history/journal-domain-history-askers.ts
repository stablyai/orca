import type Database from '../../../sqlite/sync-database'
import type { AgentSessionHistoryPage } from '#shared/agent-session/agent-session-wire'
import { readConnectorMessageAsker } from '#shared/connector-message-asker'

/** Who asked in the chat through a chat app, so a page can name people whose messages it leaves out. */
export function readJournalDomainHistoryAskers(
  db: Database.Database,
  prefix: readonly [string, string]
): AgentSessionHistoryPage['askers'] {
  // One row per person: SQLite takes `asker` from their newest named row.
  const askers = db
    .prepare(`SELECT asker, MAX(ordinal) FROM (SELECT ordinal,
        CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.body.asker') END AS asker
        FROM journal_items INDEXED BY journal_items_user_message
        WHERE session_id=? AND epoch=? AND hidden=0 AND kind='message' AND message_role='user'
        ORDER BY ordinal DESC LIMIT 500)
      WHERE json_extract(asker,'$.name') IS NOT NULL
      GROUP BY json_extract(asker,'$.source'), json_extract(asker,'$.userId')`)
    .all(...prefix)
    .flatMap((row) => {
      const asker = readConnectorMessageAsker(JSON.parse(String(row.asker)))
      return asker?.name
        ? [{ asker: { source: asker.source, userId: asker.userId, name: asker.name } }]
        : []
    })
  return askers.length > 0 ? askers : undefined
}
