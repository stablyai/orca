import type {
  AgentSessionMutationEnvelope,
  AgentSessionMutationResult
} from '../../../../shared/agent-session/agent-session-wire'
import type {
  AgentSessionThreadGoalChange,
  AgentSessionThreadGoalResult
} from '../../../../shared/agent-session/thread-goals/agent-session-thread-goal-wire'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { refuse } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { StructuredAgentSessionInputNotAdmitted } from '../delivery/structured-agent-session-input-admission'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import {
  runStructuredAgentSessionMutation,
  type StructuredAgentSessionMutationContext
} from './structured-agent-session-mutation-context'
import { runWithReadyStructuredAgentSessionOperation } from './structured-agent-session-ready-operation'
import { openWithReadyStructuredAgentSessionChild } from './structured-agent-session-operation-child'
import {
  refuseThreadGoalUnsupported,
  threadGoalPlan,
  threadGoalStartsWork
} from './structured-agent-session-thread-goal'

export async function changeStructuredAgentSessionThreadGoal(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: { envelope: AgentSessionMutationEnvelope; change: AgentSessionThreadGoalChange }
): Promise<AgentSessionMutationResult<AgentSessionThreadGoalResult>> {
  const plan = threadGoalPlan(params)
  const checkAccess = async (record: AgentSessionRecord | null) => {
    if (!record || !threadGoalStartsWork(params.change)) {
      return null
    }
    try {
      await (context.assertAgentAccess ?? context.deps.assertAgentAccess)?.(record)
      return null
    } catch (error) {
      return {
        ok: false as const,
        refusal: refuse(
          'agent_session_operation_invalid',
          { reason: 'projectAgentAccessDenied' },
          error instanceof StructuredAgentSessionInputNotAdmitted && error.outcome
            ? error.outcome.reason
            : error instanceof Error
              ? error.message
              : 'The project agent access policy could not be verified.'
        )
      }
    }
  }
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
        threadGoalPlan({
          ...params,
          signal: selection.signal,
          beforeActivate: () => checkAccess(context.deps.store.getRecord(params.envelope.sessionId))
        }),
        openWithReadyStructuredAgentSessionChild(context, params.envelope, selection)
      ),
    {
      goal: true,
      beforeAgent: (record) => {
        const unsupported = refuseThreadGoalUnsupported(
          context.deps.adapter,
          context.deps.agents,
          record?.provider
        )
        const child = context.sessions.get(params.envelope.sessionId)?.child
        return (
          unsupported ?? (child?.phase === 'ready' && !child.close ? checkAccess(record) : null)
        )
      }
    }
  )
}
