import { isDeepStrictEqual } from 'node:util'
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
  mapCodexRateLimitWindow,
  recordCodexDenials,
  recordCodexWindowProbe,
  type CodexObservation
} from './codex-rate-limit-window-mapper'
import {
  mapRpcRateLimitResetCredits,
  type RpcRateLimitResetCredits
} from './codex-reset-credit-client'

type RpcPool = CodexRateLimitWindowsSnapshot & { limitId?: unknown; rateLimitReachedType?: unknown }

export type RpcRateLimitsResponse = {
  rateLimits?: RpcPool | null
  rateLimitsByLimitId?: Record<string, RpcPool> | null
  rateLimitResetCredits?: RpcRateLimitResetCredits
}

export function mapCodexRpcRateLimits(
  wrapper: RpcRateLimitsResponse,
  observation?: CodexObservation
): ProviderRateLimits {
  const classified = classifyCodexRateLimitWindows(wrapper?.rateLimits)
  const credits = mapRpcRateLimitResetCredits(wrapper?.rateLimitResetCredits)
  const extraUsage = mapCodexCredits(wrapper?.rateLimits?.credits)
  const session = mapCodexRateLimitWindow(classified.session, CODEX_SESSION_WINDOW_MINUTES)
  const weekly = mapCodexRateLimitWindow(classified.weekly, CODEX_WEEKLY_WINDOW_MINUTES)
  const raw = wrapper?.rateLimits
  const pools = wrapper?.rateLimitsByLimitId
  if (
    observation &&
    raw?.limitId === 'codex' &&
    raw.rateLimitReachedType == null &&
    (!pools ||
      (Object.keys(pools).every((id) => id === 'codex') &&
        (!pools.codex || isDeepStrictEqual(pools.codex, raw))))
  ) {
    recordCodexWindowProbe(raw, session, weekly, observation)
  }
  // Why: workspace seats can report only a spend cap; like Claude's spend limit, show it only when no 5h/7d window exists.
  const monthly =
    session || weekly ? null : mapCodexIndividualLimitWindow(wrapper?.rateLimits?.individualLimit)
  const planType = wrapper?.rateLimits?.planType
  const reading: ProviderRateLimits = {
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
  const top = raw?.limitId === 'codex' ? raw : undefined
  const named = pools?.codex?.limitId === 'codex' ? pools.codex : undefined
  return observation && (top || named)
    ? recordCodexDenials(
        reading,
        top ?? {},
        top?.rateLimitReachedType != null || named?.rateLimitReachedType != null,
        observation,
        named
      )
    : reading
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
