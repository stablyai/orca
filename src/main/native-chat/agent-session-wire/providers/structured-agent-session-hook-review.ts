import { supportsSessionAccountUsage } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-usage'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type {
  AgentSessionHooks,
  AgentSessionHookTrust
} from '../../../../shared/agent-session/options/protocol/agent-session-hooks'
import type { StructuredAgentRegistry } from './structured-agent-registry'

export type StructuredAgentSessionHookReview = (
  record: AgentSessionRecord,
  trust: AgentSessionHookTrust | undefined,
  signal: AbortSignal
) => Promise<AgentSessionHooks>

export function structuredAgentSessionAccountCapabilities(
  record: Pick<AgentSessionRecord, 'provider' | 'location'> | null | undefined,
  agents: Pick<StructuredAgentRegistry, 'registration'>
): { accountUsage?: true; hookTrust?: true } {
  if (!record || !supportsSessionAccountUsage(record)) {
    return {}
  }
  return agents.registration(record.provider)?.adapter.reviewHooks
    ? { accountUsage: true, hookTrust: true }
    : { accountUsage: true }
}
