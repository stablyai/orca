import {
  MAX_COST_CURRENCY_CHARS,
  type AgentSessionBillingKind,
  type AgentSessionContextUsed,
  type AgentSessionLiveSpend
} from '#shared/agent-session/conversation-context/agent-session-context-usage'
import type { Usage, UsageUpdate } from '../generated/acp-protocol.generated'

export function acpUsedFromPromptUsage(usage: Usage, at: number): AgentSessionContextUsed {
  return {
    kind: 'estimate',
    capturedAt: at,
    usage: {
      inputTokens: Math.max(0, usage.inputTokens),
      cacheReadInputTokens: Math.max(0, usage.cachedReadTokens ?? 0),
      cacheCreationInputTokens: Math.max(0, usage.cachedWriteTokens ?? 0),
      outputTokens: Math.max(0, usage.outputTokens)
    }
  }
}

function emptyLiveSpend(at: number): AgentSessionLiveSpend {
  return {
    costUsd: null,
    requestCount: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    billingKind: 'unknown',
    capturedAt: at
  }
}

function sanitizeCurrency(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim().toUpperCase()
  if (!trimmed || trimmed.length > MAX_COST_CURRENCY_CHARS) {
    return undefined
  }
  return trimmed
}

export function mergeAcpUsageUpdateSpend(
  previous: AgentSessionLiveSpend | undefined,
  update: UsageUpdate,
  at: number,
  incrementRequest: boolean
): AgentSessionLiveSpend {
  const base = previous ?? emptyLiveSpend(at)
  const requestCount = base.requestCount + (incrementRequest ? 1 : 0)
  const reportedCost = update.cost
  if (
    reportedCost &&
    typeof reportedCost.amount === 'number' &&
    Number.isFinite(reportedCost.amount) &&
    reportedCost.amount >= 0
  ) {
    const currency = sanitizeCurrency(reportedCost.currency) ?? 'USD'
    const isUsd = currency === 'USD'
    // Clear any prior USD subtotal if the provider switches to a non-USD currency so stale dollars never render.
    const costUsd = isUsd ? Math.max(base.costUsd ?? 0, reportedCost.amount) : null
    const billingKind: AgentSessionBillingKind =
      reportedCost.amount > 0
        ? 'api_key'
        : base.billingKind === 'api_key'
          ? 'api_key'
          : 'subscription'
    return {
      ...base,
      costUsd,
      currency,
      requestCount,
      billingKind,
      costUnavailable: !isUsd,
      capturedAt: at
    }
  }
  return {
    ...base,
    requestCount,
    costUnavailable: base.costUsd === null ? true : base.costUnavailable,
    capturedAt: at
  }
}

export function mergeAcpPromptResponseSpend(
  previous: AgentSessionLiveSpend | undefined,
  usage: Usage,
  at: number,
  countPromptRequest: boolean
): AgentSessionLiveSpend {
  const base = previous ?? emptyLiveSpend(at)
  return {
    ...base,
    requestCount: base.requestCount + (countPromptRequest ? 1 : 0),
    inputTokens: base.inputTokens + Math.max(0, usage.inputTokens),
    outputTokens: base.outputTokens + Math.max(0, usage.outputTokens),
    cacheReadTokens: base.cacheReadTokens + Math.max(0, usage.cachedReadTokens ?? 0),
    cacheWriteTokens: base.cacheWriteTokens + Math.max(0, usage.cachedWriteTokens ?? 0),
    costUnavailable: base.costUsd === null ? true : base.costUnavailable,
    capturedAt: at
  }
}
