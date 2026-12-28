import type { ClaudeUnansweredSend } from '../../subagents/claude-subagent-journaled-identities'
import type { ClaudeLateDispatchOutcome } from '../claude-structured-dispatch-state'
import type { ClaudeSession } from '../claude-structured-session-state'
import { seedRetiredClaudeDispatchWaiters } from '../dispatch/claude-structured-dispatch-waiters'
import type { ClaudeJournalTranslator } from '../journal/claude-journal-translator-contract'
import { resolveClaudeReplayTurn } from './claude-replay-turn-resolution'

/** Orca after a restart: which turn each frame opens, and the sends from before it that it settles. */
export function restartedClaudeReplay(input: {
  sessionId: string
  providerSessionId: string
  translator?: ClaudeJournalTranslator
  unansweredSends: readonly ClaudeUnansweredSend[] | undefined
}) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolveClaudeReplayTurn reads only these fields
  const session = {
    providerSessionId: input.providerSessionId,
    translator: input.translator,
    latestReadDispatchSequence: 0,
    dispatchWaiters: [],
    retiredDispatchWaiters: []
  } as unknown as ClaudeSession
  seedRetiredClaudeDispatchWaiters(session, input.sessionId, input.unansweredSends)
  return (message: Record<string, unknown>) => {
    const settled: Extract<ClaudeLateDispatchOutcome, { providerIdentity: unknown }>[] = []
    const origin = resolveClaudeReplayTurn(session, message, (outcome) => {
      if ('providerIdentity' in outcome) {
        settled.push(outcome)
      }
    })
    const opens = origin && {
      startsTurn: true as const,
      ...(origin.clientMessageId ? { clientMessageId: origin.clientMessageId } : {})
    }
    return { opens, settled }
  }
}
