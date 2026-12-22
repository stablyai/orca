import {
  decodePersistedAgentSessionProviderHandleChain,
  type PersistedAgentSessionProviderHandleLink,
  type StructuredAgentId
} from '../provider-handles/agent-session-provider-handle'
import { isStructuredAgentId } from '../provider-handles/agent-session-provider-handle-encoding'
import {
  isAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../accounts/agent-session-account-home'

/** Bounded so repeated switches keep history ownership without growing the record without limit. */
export const MAX_AGENT_SESSION_EARLIER_PROVIDER_HANDLE_CHAINS = 32

/** One provider handle chain this chat held before a harness switch. */
export type AgentSessionEarlierProviderHandleChain = {
  provider: StructuredAgentId
  accountHome: AgentSessionAccountHome
  handleChain: PersistedAgentSessionProviderHandleLink[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function isAgentSessionEarlierProviderHandleChain(
  value: unknown
): value is AgentSessionEarlierProviderHandleChain {
  if (!isRecord(value)) {
    return false
  }
  const chain = decodePersistedAgentSessionProviderHandleChain(value.handleChain)
  return (
    isStructuredAgentId(value.provider) &&
    isAgentSessionAccountHome(value.accountHome) &&
    chain !== null &&
    chain.length > 0 &&
    chain.at(-1)?.handle.agent === value.provider
  )
}

export function hasValidEarlierProviderHandleChains(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length <= MAX_AGENT_SESSION_EARLIER_PROVIDER_HANDLE_CHAINS &&
    value.every(isAgentSessionEarlierProviderHandleChain)
  )
}
