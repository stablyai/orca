import type Database from '../../sqlite/sync-database'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  AgentSessionContextUsage,
  AgentSessionContextUsageObservation
} from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import { isAgentSessionContextClear } from '../../../shared/agent-session/conversation-context/agent-session-context-clear'
import { latestStructuredAgentContextFacts } from '../../../shared/agent-session/conversation-context/structured-agent-session-context-usage'
import { runningStructuredAgentSessionTurnItemBySequence } from '../../../shared/agent-session/view/structured-agent-session-live-turn'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { readJournalStoredItem } from './journal-stored-output-rows'
import { journalDomainContextHead } from './journal-sql-continuation-context'

export type JournalTurnContextRead =
  | { kind: 'context-floor' }
  | { kind: 'running-turn'; root?: true }
  | { kind: 'context-usage' }
export type JournalTurnContextReadResult =
  | { kind: 'context-floor'; floor: AgentJournalCursor | null }
  | { kind: 'running-turn'; running: { item: AgentJournalRenderItem; turnId: string } | null }
  | { kind: 'context-usage'; usage: AgentSessionContextUsageObservation }

type Prefix = readonly [string, string]

/** Turns and clears, newest first; ties keep the later-admitted row, as an insertion-order fold does. */
const TURN_MARKERS = `SELECT payload_json FROM journal_items INDEXED BY journal_items_turn_marker
  WHERE session_id=? AND epoch=? AND hidden=0 AND turn_marker=1`
const NEWEST_FIRST = 'ORDER BY sequence DESC, ordinal DESC'

export function readJournalSqlTurnContext(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  operation: JournalTurnContextRead
): JournalTurnContextReadResult {
  const prefix = [target.sessionId, target.epoch] as const
  switch (operation.kind) {
    case 'context-floor':
    case 'context-usage': {
      const observedCursor = journalDomainContextHead(db, target)
      const sequence = readContextFloor(db, prefix)
      const floor = sequence === null ? null : { epoch: observedCursor.epoch, sequence }
      if (operation.kind === 'context-floor') {
        return { kind: 'context-floor', floor }
      }
      return {
        kind: 'context-usage',
        usage: {
          observedCursor,
          current: readContextUsage(db, prefix),
          ...(floor && { contextFloor: floor })
        }
      }
    }
    case 'running-turn': {
      const root = operation.root ? 'AND (root=1 OR context_clear=1)' : ''
      const row = db.prepare(`${TURN_MARKERS} ${root} ${NEWEST_FIRST} LIMIT 1`).get(...prefix)
      return {
        kind: 'running-turn',
        // A turn row never stores tool output.
        running: row
          ? runningStructuredAgentSessionTurnItemBySequence([JSON.parse(String(row.payload_json))])
          : null
      }
    }
  }
}

function readContextFloor(db: Database.Database, prefix: Prefix): number | null {
  const row = db
    .prepare(`SELECT sequence FROM journal_items INDEXED BY journal_items_context_clear
    WHERE session_id=? AND epoch=? AND hidden=0 AND context_clear=1 ORDER BY sequence DESC LIMIT 1`)
    .get(...prefix)
  return row ? Number(row.sequence) : null
}

/** Walks back to the newest clear, stopping early once older rows can no longer change either fact. */
function readContextUsage(db: Database.Database, prefix: Prefix): AgentSessionContextUsage {
  const turns: AgentJournalRenderItem[] = []
  let used: number | null = null
  let usedPercentageOnly = false
  let window: number | null = null
  for (const row of db.prepare(`${TURN_MARKERS} ${NEWEST_FIRST}`).iterate(...prefix)) {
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
