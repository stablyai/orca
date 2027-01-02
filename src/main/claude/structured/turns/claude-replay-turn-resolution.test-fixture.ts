import type { ClaudeUnansweredSend } from '../../subagents/claude-subagent-journaled-identities'
import type { ClaudeLateDispatchOutcome } from '../claude-structured-dispatch-state'
import type { ClaudeSession } from '../claude-structured-session-state'
import {
  seedRetiredClaudeDispatchWaiters,
  waitForReplay
} from '../dispatch/claude-structured-dispatch-waiters'
import type { ClaudeJournalTranslator } from '../journal/claude-journal-translator-contract'
import { resolveClaudeReplayTurn } from './claude-replay-turn-resolution'

type ReplayInput = { providerSessionId: string; translator?: ClaudeJournalTranslator }

/** Which turn each frame opens, and the sends that it settles. */
function claudeReplay(input: ReplayInput, holdSends: (session: ClaudeSession) => void) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolveClaudeReplayTurn reads only these fields
  const session = {
    providerSessionId: input.providerSessionId,
    translator: input.translator,
    dispatchSequence: 0,
    latestReadDispatchSequence: 0,
    dispatchWaiters: [],
    retiredDispatchWaiters: []
  } as unknown as ClaudeSession
  holdSends(session)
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

/** Orca after a restart, holding only the sends its journal kept. */
export const restartedClaudeReplay = (
  input: ReplayInput & {
    sessionId: string
    unansweredSends: readonly ClaudeUnansweredSend[] | undefined
  }
) =>
  claudeReplay(input, (session) =>
    seedRetiredClaudeDispatchWaiters(session, input.sessionId, input.unansweredSends)
  )

/** The same Orca that wrote the send. */
export const sentClaudeReplay = (
  input: ReplayInput & { sentUuid: string; clientMessageId: string }
) =>
  claudeReplay(input, (session) => {
    waitForReplay(session, false, input.sentUuid, '', input.clientMessageId, 100)
  })
