import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentJournalRenderItem,
  AgentJournalThreadGoal
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { parseAgentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  agentSessionThreadGoalContinuation,
  currentAgentSessionThreadGoalSourceBySequence
} from '../../../../shared/agent-session/thread-goals/agent-session-thread-goal'

export type JournalThreadGoalSource = {
  goal: AgentJournalThreadGoal | null
  continues?: true
  continuedAt?: number
  row: { identity: AgentJournalItemIdentity; text: string } | null
  ownerFence?: number
}

export function journalThreadGoalSource(
  items: Iterable<AgentJournalRenderItem>
): JournalThreadGoalSource {
  const source = currentAgentSessionThreadGoalSourceBySequence(items)
  const item = source?.item
  const identity = item ? parseAgentJournalItemKey(item.itemId) : null
  const continuation = item ? agentSessionThreadGoalContinuation(item.body) : undefined
  return {
    goal: source?.goal ?? null,
    ...continuation,
    row:
      source?.goal && item?.body.kind === 'status' && identity
        ? { identity, text: item.body.text }
        : null
  }
}
