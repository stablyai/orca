import type { AutomationUsageInput } from '../../../shared/backend/backend-service-contract'
import type { AutomationRunUsage } from '../../../shared/automations/history/automation-run'
import { isLegacyAgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'

/** Every provider session id the chat has had, oldest first, when it runs that provider. */
export function chatProviderSessionIds(
  chatSessionId: string | null | undefined,
  provider: AutomationRunUsage['provider']
): string[] {
  if (!chatSessionId || !provider) {
    return []
  }
  const record = readAgentSessionRecordStore()?.getRecord(chatSessionId)
  // A resume can append another link naming the same session; each is read once.
  return record?.provider === provider
    ? [...new Set(record.providerHandleChain.map((link) => link.handle.nativeId))]
    : []
}

/** The account home a chat pinned through `variable`, from its record on this host. */
export function chatAccountHome(
  chatSessionId: string | null | undefined,
  variable: string
): string | null {
  const home = chatSessionId
    ? readAgentSessionRecordStore()?.getRecord(chatSessionId)?.accountHome
    : undefined
  return home && isLegacyAgentSessionAccountHome(home) && home.variable === variable
    ? home.path
    : null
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

/** A worker reports done a response or two before its turn ends. */
const WINDOW_TAIL_MS = 60_000

export type AgentWindowUsageInput = AutomationUsageInput & {
  /** The Orca chat that ran it; terminal runs have none. */
  chatSessionId?: string | null
  /** When the next run of the same session started; the window never reaches it. */
  nextStartedAt?: number | null
}

/** The window's end: the tail after completion, cut where the session's next run started. */
export function windowEnd(input: AgentWindowUsageInput, completedAt: number): number {
  const end = completedAt + WINDOW_TAIL_MS
  return typeof input.nextStartedAt === 'number' ? Math.min(end, input.nextStartedAt - 1) : end
}

export function knownUsage(
  provider: AutomationRunUsage['provider'],
  model: string | null,
  providerSessionId: string | null,
  tokens: { input: number; cacheRead: number; cacheWrite: number | null; output: number }
): AutomationRunUsage {
  return {
    status: 'known',
    provider,
    model,
    inputTokens: tokens.input,
    outputTokens: tokens.output,
    cacheReadTokens: tokens.cacheRead,
    cacheWriteTokens: tokens.cacheWrite,
    reasoningOutputTokens: null,
    totalTokens: tokens.input + tokens.cacheRead + (tokens.cacheWrite ?? 0) + tokens.output,
    estimatedCostUsd: null,
    estimatedCostSource: null,
    providerSessionId,
    attribution: 'provider_session_time_window',
    collectedAt: Date.now(),
    unavailableReason: null,
    unavailableMessage: null
  }
}
