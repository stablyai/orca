// What a restart offer reads from a settled chat: its newest turn and the rows settlement rewrote in
// it. Indexed reads on the reader, so a long chat sends main a few rows, not its transcript.

import type Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import { isRootAgentJournalItem } from '../../../shared/agent-session/journal/agent-session-journal-producer'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { isStructuredAgentSessionCommandTurn } from '../../../shared/agent-session/requests/structured-agent-session-command-entry'
import { isAgentSessionContextClear } from '../../../shared/agent-session/conversation-context/agent-session-context-clear'
import { readJournalStoredItem } from './journal-stored-output-rows'
import { journalDomainContextHead } from './journal-sql-continuation-context'
import { journalSqlTurnIsMemorySave } from './journal-sql-memory-save-turn'

export type JournalRestartCut = {
  cursor: AgentJournalCursor
  /** The newest root turn since the last clear, commands aside. */
  turn: AgentJournalRenderItem | null
  /** A person's message came after that turn: the chat moved on. */
  movedOn: boolean
  /** That turn's own row and its rows, when a restart's settlement rewrote them. */
  recovered: AgentJournalRenderItem[]
}

export function readJournalDomainRestartCut(
  db: Database.Database,
  target: { sessionId: string; epoch: string }
): JournalRestartCut {
  const prefix = [target.sessionId, target.epoch] as const
  const cursor = journalDomainContextHead(db, target)
  const bodyOf = (itemId: string) => {
    const row = db
      .prepare(`SELECT payload_json FROM journal_items
      WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0`)
      .get(...prefix, itemId)
    return row ? readJournalStoredItem(db, prefix, row.payload_json).body : null
  }
  let found: {
    item: AgentJournalRenderItem
    ordinal: number
    turn: NonNullable<ReturnType<typeof readAgentJournalTurn>>
  } | null = null
  for (const row of db
    .prepare(`SELECT payload_json, ordinal FROM journal_items
    INDEXED BY journal_items_turn_marker
    WHERE session_id=? AND epoch=? AND hidden=0 AND turn_marker=1
    ORDER BY sequence DESC, sequence_index DESC, ordinal DESC`)
    .iterate(...prefix)) {
    const item = readJournalStoredItem(db, prefix, row.payload_json)
    if (isAgentSessionContextClear(item.body)) {
      break
    }
    const turn = readAgentJournalTurn(item.body)
    if (
      turn &&
      isRootAgentJournalItem(item) &&
      !isStructuredAgentSessionCommandTurn(turn, bodyOf)
    ) {
      found = { item, ordinal: Number(row.ordinal), turn }
      break
    }
  }
  // Orca's memory save is never offered or continued after a restart or crash: it just ends.
  if (!found || journalSqlTurnIsMemorySave(db, prefix, found.item.itemId, found.turn)) {
    return { cursor, turn: null, movedOn: false, recovered: [] }
  }
  // By admission order: settlement moves a cut turn's sequence to the chat's head, past a message the
  // person sent during it. A child agent's user-role rows are not the person's.
  const movedOn = Boolean(
    db
      .prepare(`SELECT 1 FROM journal_items INDEXED BY journal_items_user_message
      WHERE session_id=? AND epoch=? AND hidden=0 AND kind='message' AND message_role='user'
        AND root=1 AND subagent_row=0 AND ordinal > ? LIMIT 1`)
      .get(...prefix, found.ordinal)
  )
  const recovered = db
    .prepare(`SELECT payload_json FROM journal_items INDEXED BY journal_items_stop_turn
    WHERE session_id=? AND epoch=? AND hidden=0 AND turn_item_id=?
      AND payload_json LIKE '%"recovered":true%'`)
    .all(...prefix, found.item.itemId)
    .map((row) => readJournalStoredItem(db, prefix, row.payload_json))
  return {
    cursor,
    turn: found.item,
    movedOn,
    recovered: found.item.recovered ? [found.item, ...recovered] : recovered
  }
}
