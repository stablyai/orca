import type {
  AgentJournalProducerLinkage,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'

/**
 * A helper (subagent) thread imported from Codex's history: its rows carry its producer linkage,
 * as the live translator writes them, and it has no turn rows of its own (its turns aren't drawn
 * in the chat's timeline).
 */
export type CodexHistoryHelper = {
  /** Where a turn's new rows sit, by its start (seconds): the chat's turn running then, as live. */
  turnScope: (startedAt: unknown) => AgentJournalTurnScope
  /** Its linkage for one of its turns: agentId, the parent that spawned it, and which run. */
  linkage: (turnId: string) => AgentJournalProducerLinkage
  /** Its ancestors' turns: a helper spawned with their context lists them first, as its own. */
  inherited?: ReadonlySet<string>
  pending?: () => { lineage: string[]; children: string[] }
}

/** A helper row's linkage: its real parent, and a saved row keeps the run the live one named. */
export function codexHelperRowLinkage(
  helper: CodexHistoryHelper,
  turnId: string,
  saved: Pick<AgentJournalRenderItem, 'attempt'> | null
): AgentJournalProducerLinkage {
  const { attempt, ...linkage } = helper.linkage(turnId)
  const run = saved ? saved.attempt : attempt
  return { ...linkage, ...(run !== undefined ? { attempt: run } : {}) }
}
