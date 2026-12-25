import { agentAttentionTurnAt } from './agent-attention-acknowledgement'
import type { AgentStatusEntry } from '../../../shared/agent-status/contracts/agent-status-types'

export function shouldSuppressAcknowledgedBell(
  entry:
    | Pick<AgentStatusEntry, 'state' | 'stateStartedAt' | 'stateHistory' | 'sessionBoundary'>
    | undefined,
  acknowledgedAt: number | undefined
): boolean {
  if (
    !entry ||
    entry.state !== 'done' ||
    entry.sessionBoundary === true ||
    acknowledgedAt === undefined ||
    acknowledgedAt <= 0 ||
    !Number.isFinite(acknowledgedAt)
  ) {
    return false
  }
  const turnStartedAt = agentAttentionTurnAt(entry)
  return turnStartedAt > 0 && Number.isFinite(turnStartedAt) && acknowledgedAt >= turnStartedAt
}
