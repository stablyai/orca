import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { codexToolTurnKey } from '../provider-history/journal-codex-tool-turn'
import type Database from '../../../sqlite/sync-database'
import { JOURNAL_HISTORY_ITEMS_LIMIT } from './journal-history-items'

/** Only item IDs cross the deterministic prompt lookup; historical bodies stay in SQLite. */
export function* journalDomainUserItemIds(
  db: Database.Database,
  prefix: readonly [string, string]
): Iterable<string> {
  for (const row of db
    .prepare(`SELECT item_id FROM journal_items INDEXED BY journal_items_user_message
    WHERE session_id=? AND epoch=? AND hidden=0 AND kind='message' AND message_role='user'
    ORDER BY ordinal`)
    .iterate(...prefix)) {
    yield String(row.item_id)
  }
}

/** Turns a user item opened, directly or through a provider alias, in admission order. */
export function journalDomainHistoryOpeners(
  db: Database.Database,
  prefix: readonly [string, string],
  itemId: string
): string[] {
  const rows = db
    .prepare(`SELECT item_id FROM journal_items INDEXED BY journal_items_opener
    WHERE session_id=?1 AND epoch=?2 AND hidden=0 AND opener_item_id IN (
      SELECT ?3 UNION SELECT provider_item_id FROM journal_item_aliases
      WHERE session_id=?1 AND epoch=?2 AND item_id=?3)
    ORDER BY ordinal, rowid LIMIT ?4`)
    .all(...prefix, itemId, JOURNAL_HISTORY_ITEMS_LIMIT + 1)
  if (rows.length > JOURNAL_HISTORY_ITEMS_LIMIT) {
    throw new Error('history-workspace-too-large')
  }
  return rows.map((row) => String(row.item_id))
}

type Prefix = readonly [string, string]

export function readJournalSettlementValue(db: Database.Database, prefix: Prefix, key: string) {
  const row = db
    .prepare(`SELECT settlement_id FROM journal_settlements
      WHERE session_id=? AND epoch=? AND settlement_id>=? AND settlement_id<? LIMIT 1`)
    .get(...prefix, `${key}:`, `${key};`)
  return row ? String(row.settlement_id).slice(key.length + 1) : undefined
}

// Include an adopted turn in the reader's copy, without rewriting a legacy result.
export function withCodexToolTurn(
  db: Database.Database,
  prefix: Prefix,
  item: AgentJournalRenderItem | null
) {
  const helper = item?.agentId && item.itemId.includes('codex-item')
  if (helper && item.body.kind === 'tool-call' && !item.body.codexHelperTurnId) {
    const owner = readJournalSettlementValue(db, prefix, codexToolTurnKey(item))
    if (owner) {
      item.body.codexHelperTurnId = owner
    }
  }
  return item
}
