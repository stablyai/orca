import type {
  AgentSessionRewindRecord,
  AgentSessionRewindResult
} from '#shared/agent-session/lifecycle/rewind/agent-session-rewind'

export function completedStructuredRewind(
  prior: AgentSessionRewindRecord | undefined,
  callerKey: string,
  operationId: string
): AgentSessionRewindResult | null {
  return prior?.operationId === operationId &&
    prior.callerKey === callerKey &&
    prior.phase === 'completed' &&
    prior.epoch
    ? {
        itemId: prior.itemId,
        epoch: prior.epoch,
        ...(prior.sequence !== undefined ? { sequence: prior.sequence } : {}),
        ...(prior.filesRestored !== undefined ? { filesRestored: prior.filesRestored } : {}),
        ...(prior.filesKeptOfUnknownAge ? { filesKeptOfUnknownAge: true } : {}),
        ...(prior.filesRollbackIncomplete ? { filesRollbackIncomplete: true } : {}),
        ...(prior.filesPartlyRestored ? { filesPartlyRestored: prior.filesPartlyRestored } : {})
      }
    : null
}
