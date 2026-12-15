import type Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionThreadGoalStartsTurns } from '../../../shared/agent-session/thread-goals/agent-session-thread-goal'
import { readJournalStoredItem } from './journal-stored-output-rows'

type Prefix = readonly [string, string]

export type JournalSqlGoalRow = {
  item: AgentJournalRenderItem
  ownerFence: number
}

/** The newest transition wins; on equal sequence the earlier-admitted row, as a fold scan keeps it. */
export function readJournalSqlGoalRow(
  db: Database.Database,
  prefix: Prefix
): JournalSqlGoalRow | null {
  const row = db
    .prepare(`SELECT payload_json, owner_fence FROM journal_items INDEXED BY journal_items_goal_transition
    WHERE session_id=? AND epoch=? AND hidden=0 AND goal_transition=1 ORDER BY sequence DESC, ordinal ASC LIMIT 1`)
    .get(...prefix)
  return row
    ? {
        item: readJournalStoredItem(db, prefix, row.payload_json),
        ownerFence: Number(row.owner_fence)
      }
    : null
}

/** The live, current-context goal row that its provider keeps running without another prompt. */
export function readJournalSqlGoalContinues(
  db: Database.Database,
  prefix: Prefix,
  liveFence: number | null,
  afterFence?: number,
  switchedAtFence?: number
): JournalSqlGoalRow | null {
  if (liveFence === null) {
    return null
  }
  const row = readJournalSqlGoalRow(db, prefix)
  if (
    !row ||
    (switchedAtFence !== undefined && row.ownerFence < switchedAtFence) ||
    (afterFence !== undefined && row.ownerFence <= afterFence) ||
    !agentSessionThreadGoalStartsTurns(row.item)
  ) {
    return null
  }
  return row
}
