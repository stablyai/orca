import type { DueEdge } from './agent-prompt-due-edges'
import type { AgentPromptRequestCorrelation } from './agent-prompt-request-correlation'
import {
  settleAcceptedAgentPromptDelivery,
  type AgentPromptActivity
} from './agent-prompt-submission-verification'

type Settlement = Parameters<typeof settleAcceptedAgentPromptDelivery>[0]

/** Registers a written request, in its write order, and returns the watch that credits its turn. */
export function registerAgentPromptTurnWatch({
  correlation,
  ptyId,
  dueEdgeBeforeWrite,
  ...settlement
}: Omit<Settlement, 'acceptTurnStart' | 'forgetRequest'> & {
  correlation: AgentPromptRequestCorrelation
  ptyId: string
  dueEdgeBeforeWrite: DueEdge | undefined
}): () => ReturnType<typeof settleAcceptedAgentPromptDelivery> {
  const { baseline, readActivity } = settlement
  const { generation } = baseline
  const { requestId } = settlement.inputAccepted
  correlation.registerWatched(ptyId, requestId, baseline, dueEdgeBeforeWrite)
  return () =>
    settleAcceptedAgentPromptDelivery({
      ...settlement,
      readActivity: (): AgentPromptActivity => {
        const activity = readActivity()
        correlation.settleDueEdge(ptyId, activity)
        return activity
      },
      acceptTurnStart: (evidence) =>
        correlation.acceptTurnStart(
          ptyId,
          generation,
          requestId,
          baseline.workingSequence,
          baseline.explicitWorkingStartedAt,
          evidence
        ),
      forgetRequest: () => correlation.forget(ptyId, generation, requestId)
    }).finally(() => correlation.endWatch(ptyId, generation, requestId))
}
