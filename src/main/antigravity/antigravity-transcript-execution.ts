import { parseAgentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalTurnLifecycle } from '../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurnOutcome } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type {
  AntigravityJournalTurn,
  AntigravityTranscriptTurn,
  AntigravityWakeupWindow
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

export function completionWithWakeups(
  entry: Pick<AntigravityJournalTurn, 'nativeCompletion' | 'turnItemIds' | 'userItemId'> & {
    repliedWakeups?: ReadonlySet<string>
  },
  turns: ReadonlyMap<
    string,
    { userItemId?: string; completion?: AntigravityJournalTurn['nativeCompletion'] }
  >
): AntigravityJournalTurn['nativeCompletion'] {
  const primary = entry.nativeCompletion
  if (!primary || entry.turnItemIds.size === 1) {
    return primary
  }
  const wakeups: AntigravityWakeupWindow[] = []
  let end = primary.completedAt
  for (const id of entry.turnItemIds) {
    const turn = turns.get(id)
    if (turn?.userItemId === entry.userItemId) {
      continue
    }
    const start = turn?.completion?.sentAt
    const finish = turn?.completion?.completedAt
    if (
      end === undefined ||
      start === undefined ||
      finish === undefined ||
      start < end ||
      finish < start
    ) {
      return undefined
    }
    wakeups.push({
      sentAt: start,
      completedAt: finish,
      hasReply: entry.repliedWakeups?.has(id) === true
    })
    end = finish
  }
  return { ...primary, wakeups }
}

function sameImportedStep(itemId: string | null, recordId: string | undefined): boolean {
  const key = itemId ? parseAgentJournalItemKey(itemId) : null
  return key?.provider === 'legacy' && key.recordId === recordId
}

// A later external run can repeat the same prompt and reply with different tools.
export function antigravityExecutionEvidence(
  journal: AntigravityJournalTurn,
  transcript: AntigravityTranscriptTurn
): 'confirmed' | 'partial' | 'undated' | undefined {
  if (journal.importedOnly) {
    const replies = journal.importedAssistantIds ?? []
    return sameImportedStep(journal.userItemId, transcript.user?.recordId) &&
      replies.length === transcript.assistants.length &&
      replies.every((id, index) => sameImportedStep(id, transcript.assistants[index]?.recordId))
      ? 'confirmed'
      : undefined
  }
  const sentAt = journal.nativeCompletion?.sentAt
  const completedAt = journal.nativeCompletion?.completedAt
  const request = transcript.user?.observedAt
  if (
    sentAt === undefined ||
    completedAt === undefined ||
    (request !== undefined && (request < sentAt || request > completedAt))
  ) {
    return undefined
  }
  // A tool-only wakeup contributes no assistant step to the transcript.
  const wakeups = journal.nativeCompletion?.wakeups?.filter((wakeup) => wakeup.hasReply)
  let previous = request ?? sentAt
  let end = completedAt
  let next = 0
  let missingTime = request === undefined
  let hasDirectTime = request !== undefined
  for (const { observedAt, afterSystemMessage } of transcript.assistants) {
    if (observedAt === undefined && !afterSystemMessage) {
      missingTime = true
      continue
    }
    if (observedAt === undefined || observedAt < previous) {
      return undefined
    }
    const wakeup = wakeups?.[next]
    if (observedAt > end || (afterSystemMessage && observedAt === wakeup?.sentAt)) {
      if (
        !afterSystemMessage ||
        !wakeup ||
        observedAt < wakeup.sentAt ||
        observedAt > wakeup.completedAt
      ) {
        return undefined
      }
      next++
      end = wakeup.completedAt
    }
    if (!afterSystemMessage) {
      hasDirectTime = true
    }
    previous = observedAt
  }
  if (next !== (wakeups?.length ?? 0)) {
    return undefined
  }
  if (!missingTime) {
    return 'confirmed'
  }
  if (
    journal.userTextEmpty ||
    !journal.assistTextDigest ||
    journal.assistTextDigest !== transcript.fullAssistDigest
  ) {
    return undefined
  }
  return hasDirectTime ? 'partial' : 'undated'
}
