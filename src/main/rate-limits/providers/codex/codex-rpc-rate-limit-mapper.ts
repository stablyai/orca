import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  classifyCodexRateLimitWindows,
  CODEX_SESSION_WINDOW_MINUTES,
  CODEX_WEEKLY_WINDOW_MINUTES,
  type CodexRateLimitWindowsSnapshot
} from './codex-rate-limit-window-classification'
import { mapCodexCredits } from './codex-credit-balance'
import {
  mapCodexIndividualLimitWindow,
  mapCodexRateLimitWindow
} from './codex-rate-limit-window-mapper'
import {
  mapRpcRateLimitResetCredits,
  type RpcRateLimitResetCredits
} from './codex-reset-credit-client'

export type RpcRateLimitsResponse = {
  rateLimits?: CodexRateLimitWindowsSnapshot | null
  rateLimitsByLimitId?: Record<string, CodexRateLimitWindowsSnapshot | null | undefined> | null
  rateLimitResetCredits?: RpcRateLimitResetCredits
}

export function mapCodexRpcRateLimits(wrapper: RpcRateLimitsResponse): ProviderRateLimits {
  const snapshot = wrapper?.rateLimitsByLimitId?.codex ?? wrapper?.rateLimits
  const classified = classifyCodexRateLimitWindows(snapshot)
  const credits = mapRpcRateLimitResetCredits(wrapper?.rateLimitResetCredits)
  const extraUsage = mapCodexCredits(snapshot?.credits)
  const session = mapCodexRateLimitWindow(classified.session, CODEX_SESSION_WINDOW_MINUTES)
  const weekly = mapCodexRateLimitWindow(classified.weekly, CODEX_WEEKLY_WINDOW_MINUTES)
  // Why: workspace seats can report only a spend cap; like Claude's spend limit, show it only when no 5h/7d window exists.
  const monthly =
    session || weekly ? null : mapCodexIndividualLimitWindow(snapshot?.individualLimit)
  const planType = snapshot?.planType
  return {
    provider: 'codex',
    session,
    weekly,
    monthly,
    ...(credits !== undefined ? { rateLimitResetCredits: credits } : {}),
    ...(extraUsage ? { extraUsage } : {}),
    ...(typeof planType === 'string' ? { planType } : {}),
    updatedAt: Date.now(),
    error: null,
    status: 'ok'
  }
}

export type CodexAccountUsageRead = {
  account?: { type?: string; email?: string; planType?: string } | null
  rateLimits: ProviderRateLimits
  live?: boolean
}

/** The account signs in with an API key, which has no ChatGPT usage limits to read. */
export class CodexUsageApiKeyAuthError extends Error {
  constructor() {
    super('API key authentication requires a ChatGPT account for usage')
  }
}
