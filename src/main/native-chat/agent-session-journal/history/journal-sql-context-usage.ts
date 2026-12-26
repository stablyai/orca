import { readJournalStoredItem } from '../items/journal-stored-output-rows'
import type Database from '../../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionContextUsage } from '#shared/agent-session/conversation-context/agent-session-context-usage'
import { latestStructuredAgentContextFacts } from '#shared/agent-session/conversation-context/structured-agent-session-context-usage'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { isAgentSessionContextClear } from '#shared/agent-session/conversation-context/agent-session-context-clear'

/** Turns and clears, newest first; ties keep the later-admitted row, as an insertion-order fold does. */
export const TURN_MARKERS = `SELECT payload_json FROM journal_items INDEXED BY journal_items_turn_marker
  WHERE session_id=? AND epoch=? AND hidden=0 AND turn_marker=1`
export const NEWEST_TURN_FIRST = 'ORDER BY sequence DESC, ordinal DESC'

// Filter in SQLite so sessions without spending history need no extra turn hydration.
function readSpend(
  db: Database.Database,
  prefix: readonly [string, string]
): AgentSessionContextUsage {
  const filter = `AND (context_clear=1 OR instr(payload_json, '"sessionSpend') > 0)`
  for (const row of db
    .prepare(`${TURN_MARKERS} ${filter} ${NEWEST_TURN_FIRST}`)
    .iterate(...prefix)) {
    const item = readJournalStoredItem(db, prefix, row.payload_json)
    if (isAgentSessionContextClear(item.body)) {
      break
    }
    const facts = readAgentJournalTurn(item.body)?.contextUsage
    if (facts?.sessionSpendGap) {
      return { sessionSpendGap: true }
    }
    if (facts?.sessionSpend) {
      return { sessionSpend: facts.sessionSpend }
    }
  }
  return {}
}

/** Walks back to the newest clear, stopping early once older rows can no longer change either fact. */
export function readContextUsage(
  db: Database.Database,
  prefix: readonly [string, string],
  mode: true | 'spend'
): AgentSessionContextUsage {
  if (mode === 'spend') {
    return readSpend(db, prefix)
  }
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
  const facts = latestStructuredAgentContextFacts(turns.toReversed())
  return facts.sessionSpend || facts.sessionSpendGap
    ? facts
    : { ...facts, ...readSpend(db, prefix) }
}
