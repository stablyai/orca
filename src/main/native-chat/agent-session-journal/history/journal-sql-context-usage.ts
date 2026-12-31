import { journalContextEpoch } from '../context-epochs/journal-context-epoch'
import { readJournalStoredItem } from '../items/journal-stored-output-rows'
import type Database from '../../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalContextUsage } from '../../../../shared/agent-session/conversation-context/agent-session-context-usage'
import { latestStructuredAgentContextFacts } from '../../../../shared/agent-session/conversation-context/structured-agent-session-context-usage'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { isAgentSessionContextClear } from '../../../../shared/agent-session/conversation-context/agent-session-context-clear'

/** Turns and clears, newest first; ties keep the later-admitted row, as an insertion-order fold does. */
export const TURN_MARKERS = `SELECT payload_json FROM journal_items INDEXED BY journal_items_turn_marker
  WHERE session_id=? AND epoch=? AND hidden=0 AND turn_marker=1`
export const NEWEST_TURN_FIRST = 'ORDER BY sequence DESC, ordinal DESC'

/** Walks back to the newest clear, stopping early once older rows can no longer change either fact. */
export function readContextUsage(
  db: Database.Database,
  prefix: readonly [string, string]
): AgentJournalContextUsage {
  const turns: AgentJournalRenderItem[] = []
  let used: number | null = null
  let usedPercentageOnly = false
  let window: number | null = null
  for (const row of db.prepare(`${TURN_MARKERS} ${NEWEST_TURN_FIRST}`).iterate(...prefix)) {
    const item = readJournalStoredItem(db, prefix, row.payload_json)
    if (
      used !== null &&
      ((usedPercentageOnly && item.sequence < used) ||
        (window !== null && item.sequence < Math.min(used, window)))
    ) {
      break
    }
    turns.push(item)
    if (isAgentSessionContextClear(item.body)) {
      break
    }
    const facts = readAgentJournalTurn(item.body)?.contextUsage
    if (facts?.used) {
      if (used === null) {
        used = item.sequence
        usedPercentageOnly = facts.used.kind === 'percentage'
      } else if (item.sequence === used) {
        usedPercentageOnly &&= facts.used.kind === 'percentage'
      }
    }
    window ??= facts?.window ? item.sequence : null
  }
  const totals = db
    .prepare(`SELECT COUNT(*) AS count, COALESCE(MAX(sequence), 0) AS latest,
      (SELECT context_boundary FROM journal_chat_state WHERE session_id=? AND epoch=?) AS boundary
    FROM journal_items INDEXED BY journal_items_kind
    WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND kind='status'
      AND sequence > (SELECT COALESCE(MAX(sequence), 0) FROM journal_items
        INDEXED BY journal_items_context_clear
        WHERE session_id=? AND epoch=? AND hidden=0 AND context_clear=1)
      AND json_extract(payload_json, '$.body.presentation')='compaction'`)
    .get(...prefix, ...prefix, ...prefix)!
  return {
    ...latestStructuredAgentContextFacts(turns.toReversed()),
    compactions: {
      epoch: journalContextEpoch(prefix[1], Number(totals.boundary)),
      count: Number(totals.count),
      latestSequence: Number(totals.latest)
    }
  }
}
