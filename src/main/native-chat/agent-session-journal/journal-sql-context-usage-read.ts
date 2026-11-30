// The whole-journal context facts (the composer ring's fallback and the memory-save trigger), in a
// bounded number of indexed reads whatever the chat's length.
import type Database from '../../sqlite/sync-database'
import type { AgentSessionContextUsage } from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import { latestStructuredAgentContextFacts } from '../../../shared/agent-session/conversation-context/structured-agent-session-context-usage'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { readJournalStoredItem } from './journal-stored-output-rows'

type Prefix = readonly [sessionId: string, epoch: string]

/** Turn rows a context read looks through for the newest measured usage; every answered turn
 *  restates it, so an older one is stale. */
export const CONTEXT_USAGE_TURN_ROWS = 64

/** Window rows the fallback looks through, newest written first. A writer records a window only
 *  when none is held, so a chat whose turns stopped restating it has few; a chat whose turns state
 *  it on every row has thousands, and the bound keeps their sort off the turn-end path. */
export const CONTEXT_WINDOW_FALLBACK_ROWS = 64

/** The newest window since the clear among the newest written window rows: their index keeps
 *  write order, so only those rows are visited and sorted, never every window row the chat has. */
export const CONTEXT_WINDOW_FALLBACK_SQL = `SELECT payload_json FROM journal_items WHERE rowid=(
  SELECT kept FROM (SELECT rowid AS kept, sequence, ordinal
    FROM journal_items INDEXED BY journal_items_context_window
    WHERE session_id=? AND epoch=? AND hidden=0 AND context_window=1
    ORDER BY rowid DESC LIMIT ${CONTEXT_WINDOW_FALLBACK_ROWS})
  WHERE sequence>? ORDER BY sequence DESC, ordinal DESC LIMIT 1)`

/** The newest usage and window since the newest clear, in a bounded number of indexed reads
 *  whatever the chat's length: the newest turn rows for usage, and the window, which a writer
 *  records only when none is held, from its own index when those rows don't restate it. */
export function readContextUsage(db: Database.Database, prefix: Prefix): AgentSessionContextUsage {
  const clear = db
    .prepare(`SELECT sequence FROM journal_items INDEXED BY journal_items_context_clear
    WHERE session_id=? AND epoch=? AND hidden=0 AND context_clear=1
    ORDER BY sequence DESC LIMIT 1`)
    .get(...prefix)
  const floor = clear ? Number(clear.sequence) : -1
  const turns: AgentJournalRenderItem[] = []
  let used: number | null = null
  let window: number | null = null
  for (const row of db
    .prepare(`SELECT payload_json FROM journal_items INDEXED BY journal_items_turn_marker
    WHERE session_id=? AND epoch=? AND hidden=0 AND turn_marker=1 AND sequence>?
    ORDER BY sequence DESC, ordinal DESC LIMIT ${CONTEXT_USAGE_TURN_ROWS}`)
    .iterate(...prefix, floor)) {
    const item = readJournalStoredItem(db, prefix, row.payload_json)
    if (used !== null && window !== null && item.sequence < Math.min(used, window)) {
      break
    }
    turns.push(item)
    const facts = readAgentJournalTurn(item.body)?.contextUsage
    used ??= facts?.used ? item.sequence : null
    window ??= facts?.window ? item.sequence : null
  }
  const facts = latestStructuredAgentContextFacts(turns.toReversed())
  if (window === null) {
    const held = db.prepare(CONTEXT_WINDOW_FALLBACK_SQL).get(...prefix, floor)
    // Only its window: usage that far back is stale, as the bounded rows say.
    const heldWindow = held
      ? readAgentJournalTurn(readJournalStoredItem(db, prefix, held.payload_json).body)
          ?.contextUsage?.window
      : undefined
    if (heldWindow) {
      return { ...facts, window: heldWindow }
    }
  }
  return facts
}
