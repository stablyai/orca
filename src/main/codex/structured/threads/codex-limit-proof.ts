import * as fail from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionUsageLimit } from '../../../../shared/agent-session/failures/agent-session-usage-limit'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { GoneRunUsageLimitProof } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-pending-gone-run-commit'

export type MatchedCodexLimitEnd = {
  at: number
  usageLimit?: AgentSessionUsageLimit
  message?: string
}

export function codexLimitProof(
  itemId: string,
  began: number,
  m: MatchedCodexLimitEnd
): Extract<GoneRunUsageLimitProof, { kind: 'usage-limit' }> {
  const detail = m.message ? fail.providerDiagnostic(m.message, 'person') : undefined
  const f = fail.agentSessionFailureFact('usageLimitReached', { usageLimit: m.usageLimit, detail })
  const words = agentSessionFailureWords(f, { agentName: 'Codex', surface: 'row' })
  return {
    kind: 'usage-limit',
    completedAt: Math.max(m.at, began),
    statusItemId: `codex-rollout-usage-limit:${itemId}`,
    statusBody: { kind: 'status', tone: 'warning', ...words },
    settlementId: `codex-rollout-turn-end:${itemId}`
  }
}
