import { setImmediate } from 'node:timers/promises'
import type { StructuredAgentSessionExternalHistoryAdvanceInput as Advance } from '../native-chat/agent-session-wire/host/structured-agent-session-idle-child-history-refresh'
import { readAntigravityJournalView } from './antigravity-transcript-journal-view'
import {
  storeReconcileSuccess,
  storeReconcileBoundary
} from './antigravity-transcript-reconcile-cache'
import {
  type AntigravityTranscriptSource,
  revalidateAntigravitySourceStamp
} from './antigravity-transcript-source-discovery'
import { matchAntigravityTranscript } from './antigravity-transcript-steers'
import {
  antigravityAssistantsMatch,
  antigravityUserPromptsMatch
} from './antigravity-transcript-turn-matching'
import { readAntigravityTranscriptTurns } from './antigravity-transcript-turns'

export async function hasAntigravityAdvance(
  input: Advance & {
    source: AntigravityTranscriptSource
    signal: AbortSignal
    providerSessionId: string
    identityKey: string
    boundary: string
    hasPriorConversation: boolean
  }
): Promise<boolean> {
  const {
    record,
    journal,
    settlement,
    source,
    signal,
    identityKey,
    providerSessionId,
    hasPriorConversation
  } = input
  const check = () => {
    signal.throwIfAborted()
    input.assertCurrent?.()
  }
  const remember = () => {
    check()
    storeReconcileSuccess(record.sessionId, identityKey, source)
  }
  const read = await readAntigravityTranscriptTurns({
    source,
    signal,
    check,
    yieldTurn: () => setImmediate()
  })
  check()
  if (!read.ok) {
    if (read.reason !== 'file-changed') {
      remember()
    }
    return false
  }
  // ACP turn keys are not transcript step indexes. Compare the journal only for a plausible suffix.
  if (!read.tailSettled || read.turns.length < 2) {
    remember()
    return false
  }
  const baseline = await readAntigravityJournalView({
    sessionId: record.sessionId,
    providerSessionId,
    hasPriorConversation,
    history: journal,
    signal
  })
  check()
  if (baseline.tooLarge) {
    remember()
    return false
  }
  if (baseline.hasActiveWork) {
    storeReconcileBoundary(record.sessionId, identityKey, source, input.boundary, 'busy')
    return false
  }
  const matched = matchAntigravityTranscript(baseline.journalTurns, read.turns)
  if (matched.alignmentBudgetExceeded) {
    remember()
    return false
  }
  const saved = matched.journalTurns
  const last = saved.at(-1)
  const suffix = read.turns.slice(saved.length)
  if (
    !last ||
    !suffix.length ||
    !settlement.turns.some(
      (turn) =>
        last.turnItemIds.has(turn.itemId) &&
        (!turn.userItemId || turn.userItemId === last.userItemId)
    ) ||
    matched.matchedPrefix !== saved.length ||
    !saved.every((turn, index) => antigravityAssistantsMatch(turn, read.turns[index]!)) ||
    suffix.some(
      (turn) =>
        !turn.user ||
        !turn.hasAssistText ||
        !turn.finalReply ||
        (antigravityUserPromptsMatch(last, turn) && antigravityAssistantsMatch(last, turn))
    )
  ) {
    remember()
    return false
  }
  storeReconcileBoundary(record.sessionId, identityKey, source, input.boundary, 'advanced')
  return true
}

export function recheckAntigravityAdvance(
  source: AntigravityTranscriptSource,
  deadline: number,
  closed?: AbortSignal
) {
  return async (interrupt?: AbortSignal) => {
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      return false
    }
    const signals = [AbortSignal.timeout(remaining)]
    if (closed) {
      signals.push(closed)
    }
    if (interrupt) {
      signals.push(interrupt)
    }
    return (
      (await revalidateAntigravitySourceStamp(source, AbortSignal.any(signals))) === source.stamp
    )
  }
}
