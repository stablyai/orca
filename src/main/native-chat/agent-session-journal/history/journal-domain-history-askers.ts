import type Database from '../../../sqlite/sync-database'
import type { AgentSessionHistoryPage } from '#shared/agent-session/agent-session-wire'
import { connectorTaggedId } from '#shared/connectors/slack-mention-tokens'

/** The latest people who asked through a chat app, in the page's own scope (`where`). */
export function readJournalDomainHistoryAskers(
  db: Database.Database,
  where: string,
  prefix: readonly [string, string]
): AgentSessionHistoryPage['askers'] {
  // `name` comes from a person's newest named row; a row without a plain id is skipped.
  // Well inside what a phone's frame keeps for all of a page's details; the latest people come first.
  let room = 16 * 1024
  return db
    .prepare(`SELECT source, id, name, MAX(iif(name IS NULL, -1, ordinal)) AS latest FROM (
        SELECT ordinal, asker->>'source' AS source,
          iif(json_type(asker,'$.userId')='text', asker->>'userId', NULL) AS id,
          iif(json_type(asker,'$.name')='text' AND length(asker->>'name')<=200, nullif(trim(asker->>'name'),''), NULL) AS name
        FROM (SELECT ordinal, iif(json_valid(payload_json), payload_json->'$.body.asker', NULL) AS asker
          FROM journal_items INDEXED BY journal_items_user_message
          WHERE ${where} AND kind='message' AND message_role='user' ORDER BY ordinal DESC LIMIT 500))
      WHERE source IN ('slack','lark','discord','teams','plugin') AND length(id) BETWEEN 1 AND 512
      GROUP BY source, id ORDER BY latest DESC LIMIT 50`)
    .all(...prefix)
    .map(({ source, id, name }) => ({
      id: connectorTaggedId(String(source), String(id)),
      ...(name === null ? {} : { name: String(name) })
    }))
    .filter((person) => (room -= Buffer.byteLength(JSON.stringify(person))) >= 0)
}
