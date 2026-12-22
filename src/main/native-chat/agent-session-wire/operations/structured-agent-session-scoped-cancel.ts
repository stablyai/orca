import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import {
  mutateStructuredAgentSession,
  type StructuredAgentSessionMutationContext
} from './structured-agent-session-mutation-context'
import { cancelPlan } from './structured-agent-session-mutation-plans'
import { openForProviderWrite } from './structured-agent-session-send-preparation'
import { noteBackgroundStopRequested } from '../termination/background-stop-requests'

export function cancelScopedSessionTurn(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: Parameters<typeof cancelPlan>[0]
) {
  const { sessionId } = params.envelope
  if (params.scope === 'background-tasks') {
    noteBackgroundStopRequested(sessionId)
  }
  return mutateStructuredAgentSession(
    context,
    caller,
    params.envelope,
    cancelPlan({
      ...params,
      childWork: () => context.readChildWork(sessionId),
      acknowledgeStops: (evidence) => context.publishChildWork(sessionId, evidence),
      captureStops: (targets) =>
        context.captureChildWorkStops(
          sessionId,
          targets.map((target) => target.providerId)
        ),
      // At rest, Stop all can end unlisted work with its agent.
      ...(params.taskId === undefined
        ? {
            unlisted: {
              present: () => context.childWorkIncomplete(sessionId),
              stop: () =>
                context.stopAgent(sessionId, {
                  cause: 'evict',
                  evictedBy: 'stop-all',
                  resting: true
                })
            }
          }
        : {})
    }),
    openForProviderWrite(context, params.envelope)
  )
}
