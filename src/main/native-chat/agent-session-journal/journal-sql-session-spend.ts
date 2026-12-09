import type Database from '../../sqlite/sync-database'
import {
  contextTokensFromUsage,
  readBillableTurnSpend,
  type AgentSessionContextUsage,
  type AgentSessionJournalSpend,
  type AgentSessionTokenUsage
} from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import { isAgentSessionContextClear } from '../../../shared/agent-session/conversation-context/agent-session-context-clear'
import { latestStructuredAgentContextFacts } from '../../../shared/agent-session/conversation-context/structured-agent-session-context-usage'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { readJournalStoredItem } from './journal-stored-output-rows'

const TURN_MARKERS_DESC = `SELECT payload_json FROM journal_items INDEXED BY journal_items_turn_marker
  WHERE session_id=? AND epoch=? AND hidden=0 AND turn_marker=1
  ORDER BY sequence DESC, ordinal DESC`

const ROOT_TURN_MARKERS_ASC = `SELECT payload_json FROM journal_items INDEXED BY journal_items_turn_marker
  WHERE session_id=? AND epoch=? AND hidden=0 AND turn_marker=1 AND root=1
  ORDER BY sequence ASC, ordinal ASC`

/** Walks back to the newest clear, stopping early once older rows can no longer change either fact. */
export function readJournalContextUsage(
  db: Database.Database,
  prefix: readonly [string, string]
): AgentSessionContextUsage {
  const turns: AgentJournalRenderItem[] = []
  let used: number | null = null
  let usedPercentageOnly = false
  let window: number | null = null
  for (const row of db.prepare(TURN_MARKERS_DESC).iterate(...prefix)) {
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
  return latestStructuredAgentContextFacts(turns.toReversed())
}

/** Aggregates settled root-turn spend across the whole epoch so totals survive trimming and pagination. */
export function readJournalSessionSpend(
  db: Database.Database,
  prefix: readonly [string, string]
): AgentSessionJournalSpend {
  const byTurn = new Map<string, AgentSessionTokenUsage>()
  let settledThroughSequence = 0
  for (const row of db.prepare(ROOT_TURN_MARKERS_ASC).iterate(...prefix)) {
    const item = readJournalStoredItem(db, prefix, row.payload_json)
    if (item.agentId || item.parentAgentId) {
      continue
    }
    const turn = readAgentJournalTurn(item.body)
    if (!turn || turn.state === 'running') {
      continue
    }
    const spend = readBillableTurnSpend(turn.contextUsage)
    if (spend) {
      byTurn.set(turn.turnId, spend)
      if (item.sequence > settledThroughSequence) {
        settledThroughSequence = item.sequence
      }
    }
  }
  if (byTurn.size === 0) {
    return { settled: null, settledThroughSequence: 0, countedTurnIds: [] }
  }
  let inputTokens = 0
  let cacheCreationInputTokens = 0
  let cacheReadInputTokens = 0
  let outputTokens = 0
  let totalTokens = 0
  for (const usage of byTurn.values()) {
    inputTokens += usage.inputTokens
    cacheCreationInputTokens += usage.cacheCreationInputTokens
    cacheReadInputTokens += usage.cacheReadInputTokens
    outputTokens += usage.outputTokens
    totalTokens += contextTokensFromUsage(usage) + usage.outputTokens
  }
  if (totalTokens <= 0) {
    return { settled: null, settledThroughSequence: 0, countedTurnIds: [] }
  }
  return {
    settled: {
      totalTokens,
      inputTokens,
      outputTokens,
      cacheReadInputTokens,
      cacheCreationInputTokens,
      turnsCounted: byTurn.size
    },
    settledThroughSequence,
    countedTurnIds: Array.from(byTurn.keys())
  }
}
