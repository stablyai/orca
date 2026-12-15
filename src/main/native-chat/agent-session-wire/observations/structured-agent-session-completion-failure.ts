import type { AgentSessionTurnCompletion } from '../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type { StructuredAgentSessionStatusState } from './structured-agent-session-status-journal-projection'
import type {
  StructuredAgentSessionTurnCompletionFeedDeps,
  CompletionFeedSession
} from './structured-agent-session-turn-completion-feed'
import { onlyQuestions } from './structured-agent-session-prompt-hold'
import {
  agentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../../shared/agent-session/failures/agent-session-failure'
import type { HostUsageLimitCut } from '../recovery/structured-agent-session-usage-limit-chain'

function completionFailure(
  failure: AgentSessionFailureFact | undefined | null,
  cut: HostUsageLimitCut | null | undefined,
  reason: (cut: HostUsageLimitCut) => string | undefined
) {
  if (!cut || cut.signedOut || (failure && failure.kind !== 'usageLimitReached')) {
    return failure ? { failure } : {}
  }
  const exhaustionReason = reason(cut)
  return {
    failure:
      failure ??
      agentSessionFailureFact('usageLimitReached', {
        usageLimit: { window: cut.window, resetsAt: cut.resetsAt }
      }),
    ...(exhaustionReason ? { exhaustionReason } : {})
  }
}

export function completionOf(
  deps: StructuredAgentSessionTurnCompletionFeedDeps,
  sessionId: string,
  session: CompletionFeedSession,
  state: StructuredAgentSessionStatusState,
  turnId: string,
  outcome: AgentSessionTurnCompletion['outcome'],
  cut?: HostUsageLimitCut | null
): AgentSessionTurnCompletion {
  return {
    scope: session.params.location,
    sessionId,
    turnId,
    outcome,
    completedAt: deps.now(),
    ...(state.summary.status === 'attention'
      ? {
          awaitingUser: true as const,
          ...onlyQuestions(state.summary.attentionAsksOnlyQuestions)
        }
      : {}),
    ...completionFailure(state.turnFailure, outcome === 'failure' ? cut : null, (c) =>
      deps.exhaustionReason?.(sessionId, c)
    ),
    ...(state.quiet ? { quiet: true as const } : {})
  }
}
