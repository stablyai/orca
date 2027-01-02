import type { SessionUpdate } from '../generated/acp-protocol.generated'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import { hasStructuredPlanSteps } from './acp-plan-update'

/** Updates that prove the planner advanced past a still-running execute call in the same turn. */
export function advancesPastRunningExecute(update: SessionUpdate, dialect: AcpDialect): boolean {
  if (
    update.sessionUpdate === 'agent_message_chunk' ||
    update.sessionUpdate === 'agent_thought_chunk'
  ) {
    return update.content.type !== 'text' || update.content.text.length > 0
  }
  return (
    update.sessionUpdate === 'plan' ||
    (dialect.structuredPlanTasks === true && update.sessionUpdate === 'plan_update') ||
    // Not `tool_call`: one step starts several calls at once, right after its usage_update.
    (dialect.usageEndsModelStep === true && update.sessionUpdate === 'usage_update')
  )
}

/** Updates that open the turn they belong to. */
export const ACP_SUBSTANTIVE_UPDATES = [
  'user_message_chunk',
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update',
  'plan'
]

export function isAcpSubstantiveUpdate(update: SessionUpdate, dialect: AcpDialect): boolean {
  return (
    ACP_SUBSTANTIVE_UPDATES.includes(update.sessionUpdate) ||
    (dialect.structuredPlanTasks === true &&
      update.sessionUpdate === 'plan_update' &&
      hasStructuredPlanSteps(update))
  )
}
