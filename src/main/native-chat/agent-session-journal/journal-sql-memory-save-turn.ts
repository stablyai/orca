// Whether a turn is Orca's memory save, for the readers that offer or continue a cut turn: those must
// never continue or resend one. A few indexed point reads, run only for a cut turn.
import type Database from '../../sqlite/sync-database'
import { isBotMemorySaveMessage } from '../../../shared/agent-session/journal/agent-journal-exclusive-turn'
import type { AgentJournalTurnLifecycle } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { readJournalStoredItem } from './journal-stored-output-rows'

type Prefix = readonly [sessionId: string, epoch: string]

function bodyOf(db: Database.Database, prefix: Prefix, itemId: string) {
  const row = db
    .prepare(`SELECT payload_json FROM journal_items
    WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0`)
    .get(...prefix, itemId)
  return row ? readJournalStoredItem(db, prefix, row.payload_json).body : null
}

/** A turn's opener as its row names it (a provider's key resolves through its alias), else the
 *  person-facing message admitted just before it with no other turn between: a provider that names
 *  its own user item (Codex after a restore) does not carry Orca's origin on it. */
export function journalSqlTurnIsMemorySave(
  db: Database.Database,
  prefix: Prefix,
  turnItemId: string,
  turn: Pick<AgentJournalTurnLifecycle, 'userItemId'>
): boolean {
  const named = turn.userItemId
  if (named !== undefined) {
    if (isBotMemorySaveMessage(bodyOf(db, prefix, named))) {
      return true
    }
    const alias = db
      .prepare(`SELECT item_id FROM journal_item_aliases
      WHERE session_id=? AND epoch=? AND provider_item_id=?`)
      .get(...prefix, named)
    if (alias && isBotMemorySaveMessage(bodyOf(db, prefix, String(alias.item_id)))) {
      return true
    }
  }
  const turnRow = db
    .prepare('SELECT ordinal FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?')
    .get(...prefix, turnItemId)
  if (!turnRow) {
    return false
  }
  const opener = db
    .prepare(`SELECT payload_json, ordinal FROM journal_items INDEXED BY journal_items_user_message
    WHERE session_id=? AND epoch=? AND hidden=0 AND kind='message' AND message_role='user'
      AND root=1 AND subagent_row=0 AND ordinal < ?
    ORDER BY ordinal DESC LIMIT 1`)
    .get(...prefix, Number(turnRow.ordinal))
  if (!opener) {
    return false
  }
  const turnBetween = db
    .prepare(`SELECT 1 FROM journal_items INDEXED BY journal_items_kind
    WHERE session_id=? AND epoch=? AND hidden=0 AND kind='turn' AND root=1
      AND ordinal > ? AND ordinal < ? LIMIT 1`)
    .get(...prefix, Number(opener.ordinal), Number(turnRow.ordinal))
  return (
    !turnBetween &&
    isBotMemorySaveMessage(readJournalStoredItem(db, prefix, opener.payload_json).body)
  )
}
