import { parseAgentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalTurnLifecycle } from '../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurnOutcome } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type {
  AntigravityJournalTurn,
  AntigravityTranscriptTurn
} from './antigravity-transcript-turn-matching'

export function readAntigravityCompletion(
  turn: AgentJournalTurnLifecycle
): AntigravityJournalTurn['nativeCompletion'] {
  if (turn.state !== 'completed') {
    return undefined
  }
  return {
    outcome: readAgentJournalTurnOutcome(turn),
    sentAt: turn.requestedAt ?? turn.startedAt,
    completedAt: turn.completedAt
  }
}

function sameImportedStep(itemId: string | null, recordId: string | undefined): boolean {
  const key = itemId ? parseAgentJournalItemKey(itemId) : null
  return key?.provider === 'legacy' && key.recordId === recordId
}

// A later external run can repeat the same prompt and reply with different tools.
export function antigravityExecutionMatches(
  journal: AntigravityJournalTurn,
  transcript: AntigravityTranscriptTurn
): boolean {
  if (journal.importedOnly) {
    const replies = journal.importedAssistantIds ?? []
    return (
      sameImportedStep(journal.userItemId, transcript.user?.recordId) &&
      replies.length === transcript.assistants.length &&
      replies.every((id, index) => sameImportedStep(id, transcript.assistants[index]?.recordId))
    )
  }
  const sentAt = journal.nativeCompletion?.sentAt
  const completedAt = journal.nativeCompletion?.completedAt
  const request = transcript.user?.observedAt
  return (
    sentAt !== undefined &&
    completedAt !== undefined &&
    request !== undefined &&
    request >= sentAt &&
    request <= completedAt &&
    transcript.assistants.every(
      ({ observedAt, afterSystemMessage }) =>
        observedAt !== undefined &&
        observedAt >= request &&
        (observedAt <= completedAt || (afterSystemMessage && journal.turnItemIds.size > 1))
    )
  )
}
