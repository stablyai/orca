import type {
  AgentSessionMutationEnvelope,
  AgentSessionMutationResult
} from '../../../../shared/agent-session/agent-session-wire'
import type {
  AgentSessionThreadGoalChange,
  AgentSessionThreadGoalResult
} from '../../../../shared/agent-session/thread-goals/agent-session-thread-goal-wire'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import {
  runStructuredAgentSessionMutation,
  type StructuredAgentSessionMutationContext
} from './structured-agent-session-mutation-context'
import { openWithReadyStructuredAgentSessionChild } from './structured-agent-session-operation-child'
import { runWithReadyStructuredAgentSessionOperation } from './structured-agent-session-ready-operation'
import { refuseThreadGoalUnsupported, threadGoalPlan } from './structured-agent-session-thread-goal'
import { isSlackExecutionId, slackExecutionMutationRefusal } from './slack-execution-authority'

export async function changeStructuredAgentSessionThreadGoal(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: { envelope: AgentSessionMutationEnvelope; change: AgentSessionThreadGoalChange }
): Promise<AgentSessionMutationResult<AgentSessionThreadGoalResult>> {
  if (isSlackExecutionId(params.envelope.sessionId)) {
    return slackExecutionMutationRefusal()
  }
  const plan = threadGoalPlan(params)
  return runWithReadyStructuredAgentSessionOperation(
    context,
    caller.callerKey,
    params.envelope,
    plan,
    (selection) =>
      runStructuredAgentSessionMutation(
        context,
        caller,
        params.envelope,
        threadGoalPlan({ ...params, signal: selection.signal }),
        openWithReadyStructuredAgentSessionChild(context, params.envelope, selection)
      ),
    {
      goal: true,
      beforeAgent: (record) =>
        refuseThreadGoalUnsupported(context.deps.adapter, context.deps.agents, record?.provider)
    }
  )
}
