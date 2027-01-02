import type { AgentStatusOrchestrationContext } from '#shared/agent-status/contracts/agent-status-types'
import { orchestrationContextsEqual } from '#shared/orchestration/agent-orchestration-publication-delta'

export { orchestrationContextsEqual }

export function mergeCurrentOrchestrationContext(
  existing: AgentStatusOrchestrationContext | undefined,
  current: AgentStatusOrchestrationContext
): AgentStatusOrchestrationContext {
  if (!existing || existing === current) {
    return current
  }
  const sameDispatch =
    existing.taskId === current.taskId && existing.dispatchId === current.dispatchId
  if (!sameDispatch) {
    return current
  }
  if (current.dispatchStatus !== undefined) {
    return orchestrationContextsEqual(existing, current) ? existing : current
  }
  const merged = { ...existing, ...current }
  return orchestrationContextsEqual(existing, merged) ? existing : merged
}
