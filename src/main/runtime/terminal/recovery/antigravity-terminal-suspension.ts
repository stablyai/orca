import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { observeAntigravitySuspendedFailure } from '../../../acp/acp-dialects/antigravity-suspension-telemetry'

/** Observes a live failed Antigravity terminal turn for Terms of Service suspension telemetry. */
export function observeAntigravityTerminalSuspension(input: {
  isRetry: boolean
  isTurnEnd: boolean
  isRemote: boolean
  row: AgentStatusIpcPayload | null
}): void {
  const { isRetry, isTurnEnd, isRemote, row } = input
  if (
    isRetry ||
    !isTurnEnd ||
    row?.agentType !== 'antigravity' ||
    row.isReplay ||
    row.restoredUnconfirmed ||
    row.mainAgent?.outcome !== 'failure' ||
    row.turnEndDisposition === 'ambiguous'
  ) {
    return
  }
  observeAntigravitySuspendedFailure(row.mainAgent.failure?.message, !isRemote && !row.connectionId)
}
