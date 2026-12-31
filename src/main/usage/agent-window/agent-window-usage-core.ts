import type { AutomationUsageInput } from '#shared/backend/backend-service-contract'
import type { AutomationRunUsage } from '#shared/automations/history/automation-run'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { readChatRecords } from './chat-records'

/** Every provider session id the chat has had, oldest first, when it runs that provider. */
export function chatProviderSessionIds(
  chatSessionId: string | null | undefined,
  provider: AutomationRunUsage['provider']
): string[] {
  if (!chatSessionId || !provider) {
    return []
  }
  return recordProviderSessionIds(readChatRecords()?.getRecord(chatSessionId), provider)
}

/** Every provider session id this chat record names, oldest first, when it runs that provider. */
export function recordProviderSessionIds(
  record: Pick<AgentSessionConversationView, 'provider' | 'providerHandleChain'> | null | undefined,
  provider: AutomationRunUsage['provider']
): string[] {
  // A resume can append another link naming the same session; each is read once.
  return provider && record?.provider === provider
    ? [...new Set(record.providerHandleChain.map((link) => link.handle.nativeId))]
    : []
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
export const WINDOW_TAIL_MS = 60_000

export type AgentWindowUsageInput = AutomationUsageInput & {
  /** The Orca chat that ran it; terminal runs have none. */
  chatSessionId?: string | null
  /** When the next run of the same session started; the window never reaches it. */
  nextStartedAt?: number | null
  /** When its turn ended, if seen: a chat's next turn may start before usage is collected. */
  turnEndedAt?: number
  /** When the run's own turn began in its chat, for the per-response meters; null when unknown, and
   *  absent for a run that never waits behind another turn. */
  turnStartedAt?: number | null
}

/** The window's end: its turn's end when seen, else the tail after completion, cut where the
 *  session's next run started. */
export function windowEnd(input: AgentWindowUsageInput, completedAt: number): number {
  const end = input.turnEndedAt ?? completedAt + WINDOW_TAIL_MS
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
    // Codex's input already counts its cached tokens.
    totalTokens:
      provider === 'codex'
        ? tokens.input + tokens.output
        : tokens.input + tokens.cacheRead + (tokens.cacheWrite ?? 0) + tokens.output,
    estimatedCostUsd: null,
    estimatedCostSource: null,
    providerSessionId,
    attribution: 'provider_session_time_window',
    collectedAt: Date.now(),
    unavailableReason: null,
    unavailableMessage: null
  }
}
