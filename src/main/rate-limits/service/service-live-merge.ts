import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isCodexUsageSignInRequired } from '../../../shared/agent-accounts/codex/codex-auth-errors'
import { isClaudeNonSubscriptionUsage } from '../providers/claude/claude-usage-result'
import { hasKnownProvenanceChange, withoutResetWindows } from './service-result-policy'

/** Keep live-session windows when OAuth lacks scope for this same login. */
export function keepLiveClaudeOnMissingOAuthScope(
  fresh: ProviderRateLimits,
  current: ProviderRateLimits | null,
  now: number
): ProviderRateLimits | null {
  if (
    fresh.status === 'ok' ||
    current?.status !== 'ok' ||
    current.usageMetadata?.source !== 'live-session' ||
    hasKnownProvenanceChange(current, fresh) ||
    fresh.usageMetadata?.failureKind !== 'missing-scope'
  ) {
    return null
  }
  const live = withoutResetWindows(current, now)
  if (!live.session && !live.weekly) {
    return null
  }
  const retryAtMs = fresh.usageMetadata?.retryAtMs
  return retryAtMs ? { ...live, usageMetadata: { ...live.usageMetadata, retryAtMs } } : live
}

export function mergeFetchAlongsideLive(options: {
  fresh: ProviderRateLimits
  before: ProviderRateLimits | null
  current: ProviderRateLimits | null
  now: number
  applyStalePolicy: (
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ) => ProviderRateLimits
}): ProviderRateLimits {
  const { fresh, before, current, now, applyStalePolicy } = options
  if (
    !current ||
    current.status !== 'ok' ||
    current.usageMetadata?.source !== 'live-session' ||
    hasKnownProvenanceChange(current, fresh) ||
    fresh.status === 'unavailable' ||
    isClaudeNonSubscriptionUsage(fresh) ||
    (fresh.provider === 'codex' && isCodexUsageSignInRequired(fresh))
  ) {
    return applyStalePolicy(fresh, before)
  }
  // A reused check can predate even the live reading already present at dispatch.
  const reused =
    fresh.provider === 'claude' &&
    fresh.status === 'ok' &&
    fresh.updatedAt < (before?.updatedAt ?? 0)
  if (current === before && !reused) {
    return applyStalePolicy(fresh, before)
  }
  const live = withoutResetWindows(current, now)
  const settled = applyStalePolicy(fresh, live)
  const pickWindow = (
    liveWin: ProviderRateLimits['session'],
    beforeWin: ProviderRateLimits['session'] | undefined,
    settledWin: ProviderRateLimits['session']
  ) => (liveWin && (reused || liveWin !== beforeWin) ? liveWin : settledWin)
  return {
    ...settled,
    session: pickWindow(live.session, before?.session, settled.session),
    weekly: pickWindow(live.weekly, before?.weekly, settled.weekly),
    monthly: live.monthly && live.monthly !== before?.monthly ? live.monthly : settled.monthly,
    updatedAt: live.updatedAt,
    usageMetadata: {
      ...settled.usageMetadata,
      source: 'live-session',
      lastSuccessfulSource: 'live-session',
      readingAccount: live.usageMetadata?.readingAccount ?? settled.usageMetadata?.readingAccount
    }
  }
}
