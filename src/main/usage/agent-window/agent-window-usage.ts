import type {
  AutomationUsageClient,
  AutomationUsageInput
} from '../../../shared/backend/backend-service-contract'
import type { AutomationRunUsage } from '../../../shared/automations/history/automation-run'
import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'

/** The usage stores Orca reads a run's tokens from, by provider. */
export type AgentUsageClients = {
  claudeUsage: AutomationUsageClient | null
  codexUsage: AutomationUsageClient | null
}

export function agentUsageProvider(
  agentId: string | null | undefined
): AutomationRunUsage['provider'] {
  return agentId === 'claude' || agentId === 'codex' ? agentId : null
}

/** The agent a chat runs, from its record on this host. */
export function chatProvider(chatSessionId: string | null | undefined): string | null {
  return chatSessionId
    ? (readAgentSessionRecordStore()?.getRecord(chatSessionId)?.provider ?? null)
    : null
}

/** A chat's provider-native session id (Claude's session id, Codex's thread id), when it runs that provider. */
export function chatProviderSessionId(
  chatSessionId: string | null | undefined,
  provider: AutomationRunUsage['provider']
): string | null {
  if (!chatSessionId || !provider) {
    return null
  }
  const record = readAgentSessionRecordStore()?.getRecord(chatSessionId)
  if (record?.provider !== provider) {
    return null
  }
  return agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle.nativeId ?? null
}

export function unavailableAgentUsage(
  collectedAt: number,
  provider: AutomationRunUsage['provider'],
  unavailableReason: AutomationRunUsage['unavailableReason'],
  unavailableMessage: string
): AutomationRunUsage {
  return {
    status: 'unavailable',
    provider,
    model: null,
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    reasoningOutputTokens: null,
    totalTokens: null,
    estimatedCostUsd: null,
    estimatedCostSource: null,
    providerSessionId: null,
    attribution: null,
    collectedAt,
    unavailableReason,
    unavailableMessage
  }
}

const PROVIDER_LABEL = { claude: 'Claude', codex: 'Codex' } as const

/** One agent's tokens over a time window of its session, from the provider's usage store. */
export async function collectAgentWindowUsage(
  agentId: string | null | undefined,
  input: AutomationUsageInput,
  clients: AgentUsageClients
): Promise<AutomationRunUsage> {
  const provider = agentUsageProvider(agentId)
  if (!provider) {
    return unavailableAgentUsage(
      Date.now(),
      null,
      'provider_unsupported',
      'This agent does not report usage to Orca yet.'
    )
  }
  const client = provider === 'claude' ? clients.claudeUsage : clients.codexUsage
  const label = PROVIDER_LABEL[provider]
  if (!client) {
    return unavailableAgentUsage(
      Date.now(),
      provider,
      'scan_failed',
      `${label} usage store is unavailable.`
    )
  }
  return client
    .getAutomationRunUsage(input)
    .catch(() =>
      unavailableAgentUsage(
        Date.now(),
        provider,
        'scan_failed',
        `${label} usage was unavailable when this run finished.`
      )
    )
}
