import { claudeFrameInputUuid, isRootClaudeFrame } from './claude-turn-opening'
import { claudeReplayOpener } from './claude-replay-opener'
import type { ClaudeSession } from '../claude-structured-session-state'
import type { ClaudeLateDispatchOutcome } from '../claude-structured-dispatch-state'
import { settleClaudeDispatchWaiter } from '../dispatch/claude-structured-dispatch-waiters'

import { resolveClaudeReplayTurn } from './claude-replay-turn-resolution'
import { claudeFrameSendFacts } from './claude-command-lifecycle'

export function prepareClaudeReplayFrame(
  session: ClaudeSession | null,
  message: Record<string, unknown>,
  now = Date.now
) {
  const settlements: ClaudeLateDispatchOutcome[] = []
  const origin = session
    ? resolveClaudeReplayTurn(session, message, (settlement) => settlements.push(settlement))
    : null
  return {
    settlements,
    facts: {
      ...(origin ? { startsTurn: true as const } : {}),
      ...(origin?.requestedAt != null ? { requestedAt: origin.requestedAt } : {}),
      ...(origin?.clientMessageId ? { clientMessageId: origin.clientMessageId } : {}),
      ...claudeFrameSendFacts(session, message, origin !== null),
      ...(origin || message.type === 'result' ? { observedAt: now() } : {})
    }
  }
}

/** Settle an early echo once the journal has published the correlated output. */
export function settleClaudeOutputEcho(
  session: ClaudeSession | null,
  message: Record<string, unknown>,
  previousTurnId: string | null
): void {
  if (
    !session ||
    (message.type !== 'assistant' && message.type !== 'stream_event') ||
    !isRootClaudeFrame(message) ||
    message.session_id !== session.providerSessionId
  ) {
    return
  }
  const input = claudeFrameInputUuid(message)
  if (!input && session.translator?.currentTurnId === previousTurnId) {
    return
  }
  for (const waiter of session.dispatchWaiters) {
    if (waiter.echoUuid && (!input || waiter.sentUuid === input)) {
      const opener = claudeReplayOpener(session, waiter, input ? 'output' : undefined)
      if (opener && opener !== 'ambiguous') {
        settleClaudeDispatchWaiter(
          session,
          waiter,
          waiter.echoUuid,
          session.reportDeferredDispatch,
          opener
        )
        return
      }
    }
  }
}

/** Retain send ownership until publication and its delivery receipts have both settled. */
export function withClaudeReplaySettlements(
  session: ClaudeSession | null,
  settlements: ClaudeLateDispatchOutcome[],
  publish: () => void,
  report: (settlement: ClaudeLateDispatchOutcome) => void
): void {
  const reported = session?.unreportedSettlements
  if (session && settlements.length > 0) {
    session.unreportedSettlements = new Set([
      ...(reported ?? []),
      ...settlements.map((settlement) => settlement.clientMessageId)
    ])
  }
  try {
    publish()
  } finally {
    try {
      for (const settlement of settlements) {
        report(settlement)
      }
    } finally {
      if (session) {
        session.unreportedSettlements = reported
      }
    }
  }
}
