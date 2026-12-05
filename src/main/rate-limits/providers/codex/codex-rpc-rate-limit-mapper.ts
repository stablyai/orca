import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  classifyCodexRateLimitWindows,
  CODEX_SESSION_WINDOW_MINUTES,
  type CodexRateLimitWindowsSnapshot
} from './codex-rate-limit-window-classification'
import { mapCodexCredits } from './codex-credit-balance'
import {
  mapCodexIndividualLimitWindow,
  mapCodexRateLimitWindow,
  mapCodexWeeklyWindow,
  mapCodexWeeklyBucket
} from './codex-rate-limit-window-mapper'
import {
  mapRpcRateLimitResetCredits,
  type RpcRateLimitResetCredits
} from './codex-reset-credit-client'

export type RpcRateLimitsResponse = {
  rateLimits?: CodexRateLimitWindowsSnapshot | null
  rateLimitsByLimitId?: Record<string, CodexRateLimitWindowsSnapshot | null> | null
  rateLimitResetCredits?: RpcRateLimitResetCredits
}

export function mapCodexRpcRateLimits(wrapper: RpcRateLimitsResponse): ProviderRateLimits {
  const legacy = wrapper?.rateLimits
  const byId = wrapper?.rateLimitsByLimitId ?? {}
  const scopedId = legacy?.limitId && legacy.limitId !== 'codex' ? legacy.limitId : null
  const account = byId.codex ?? (scopedId ? null : legacy)
  const snapshots = scopedId && legacy ? { [scopedId]: legacy, ...byId } : byId
  const weeklyBuckets = Object.entries(snapshots).flatMap(([id, snapshot]) => {
    if (id === 'codex' || !snapshot) {
      return []
    }
    const name =
      typeof snapshot.limitName === 'string' && snapshot.limitName.trim()
        ? snapshot.limitName.trim()
        : id
    return mapCodexWeeklyBucket(name, snapshot)
  })
  const classified = classifyCodexRateLimitWindows(account)
  const credits = mapRpcRateLimitResetCredits(wrapper?.rateLimitResetCredits)
  const extraUsage = mapCodexCredits(account?.credits)
  const session = mapCodexRateLimitWindow(classified.session, CODEX_SESSION_WINDOW_MINUTES)
  const weekly = mapCodexWeeklyWindow(classified.weekly)
  // Why: workspace seats can report only a spend cap; like Claude's spend limit, show it only when no 5h/7d window exists.
  const monthly = session || weekly ? null : mapCodexIndividualLimitWindow(account?.individualLimit)
  const planType = account?.planType
  return {
    provider: 'codex',
    session,
    weekly,
    monthly,
    ...(weeklyBuckets.length ? { weeklyBuckets } : {}),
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
