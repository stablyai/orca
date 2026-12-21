import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import {
  agentSessionExecutionLocationsEqual,
  type AgentSessionExecutionLocation
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAttentionEdge } from '../../../../shared/agent-session/view/agent-session-attention'

type QuestionAttentionDeps = {
  deliver: (
    edge: AgentSessionAttentionEdge,
    summary: AgentSessionStatusSummary,
    questionId: string
  ) => void
  reconcile: (
    scope: AgentSessionExecutionLocation,
    sessionId: string,
    questionId: string | null
  ) => void
  now: () => number
}

type ObservedQuestion = { scope: AgentSessionExecutionLocation; questionId: string | null }

export function createStructuredQuestionAttention(deps: QuestionAttentionDeps) {
  const observed = new Map<string, ObservedQuestion>()
  return {
    observeStatus: (
      summary: AgentSessionStatusSummary,
      scope: AgentSessionExecutionLocation,
      options: { replay: boolean }
    ): void => {
      const { sessionId } = summary
      const question = summary.awaitsAnswer ? summary.awaitsQuestion : undefined
      const questionId = question?.itemId ?? null
      const previous = observed.get(sessionId)
      const moved = previous && !agentSessionExecutionLocationsEqual(previous.scope, scope)
      if (previous && !moved && previous.questionId === questionId) {
        return
      }
      observed.set(sessionId, { scope, questionId })
      if (moved) {
        deps.reconcile(previous.scope, sessionId, null)
      }
      deps.reconcile(scope, sessionId, questionId)
      // Replay may coalesce a live update after the initial restored baseline.
      if (question && (previous || !options.replay)) {
        deps.deliver(
          {
            type: 'prompt',
            prompt: {
              scope,
              sessionId,
              promptId: question.itemId,
              raisedAt: deps.now(),
              asksOnlyQuestions: true
            }
          },
          summary,
          question.itemId
        )
      }
    },
    forget: (sessionId: string): void => {
      observed.delete(sessionId)
    },
    clear: (): void => observed.clear()
  }
}
