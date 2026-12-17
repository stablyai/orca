import type { AgentJournalTurnLifecycle } from '../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurnOutcome } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentJournalTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import type {
  AntigravityJournalTurn,
  AntigravityTranscriptTurn
} from './antigravity-transcript-turn-matching'

type AntigravityWakeupWindow = { sentAt: number; completedAt: number; hasReply: boolean }

export type AntigravityCompletion = {
  outcome: AgentJournalTurnOutcome | null
  sentAt?: number
  completedAt?: number
  wakeups?: readonly AntigravityWakeupWindow[]
}

export function readAntigravityCompletion(
  turn: AgentJournalTurnLifecycle
): AntigravityCompletion | undefined {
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
  turns: ReadonlyMap<string, { userItemId?: string; completion?: AntigravityCompletion }>
): AntigravityCompletion | undefined {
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

// A later external run can repeat the same prompt and reply with different tools.
export function matchesAntigravityExecution(
  journal: AntigravityJournalTurn,
  transcript: AntigravityTranscriptTurn
): boolean {
  const sentAt = journal.nativeCompletion?.sentAt
  const completedAt = journal.nativeCompletion?.completedAt
  const request = transcript.user?.observedAt
  if (
    sentAt === undefined ||
    completedAt === undefined ||
    request === undefined ||
    request < sentAt ||
    request > completedAt
  ) {
    return false
  }
  // A tool-only wakeup contributes no assistant step to the transcript.
  const wakeups = journal.nativeCompletion?.wakeups?.filter((wakeup) => wakeup.hasReply)
  let previous = request
  let end = completedAt
  let next = 0
  for (const { observedAt, afterSystemMessage } of transcript.assistants) {
    if (observedAt === undefined || observedAt < previous) {
      return false
    }
    const wakeup = wakeups?.[next]
    if (observedAt > end || (afterSystemMessage && observedAt === wakeup?.sentAt)) {
      if (
        !afterSystemMessage ||
        !wakeup ||
        observedAt < wakeup.sentAt ||
        observedAt > wakeup.completedAt
      ) {
        return false
      }
      next++
      end = wakeup.completedAt
    }
    previous = observedAt
  }
  return next === (wakeups?.length ?? 0)
}
