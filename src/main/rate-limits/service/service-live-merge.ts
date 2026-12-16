import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isCodexUsageSignInRequired } from '../../../shared/agent-accounts/codex/codex-auth-errors'
import {
  isSameClaudeUsageWindow,
  isStaleClaudeUsageWindow
} from '../providers/claude/claude-usage-window'
import { isClaudeNonSubscriptionUsage } from '../providers/claude/claude-usage-result'
import { hasKnownProvenanceChange, withoutResetWindows } from './service-result-policy'
import { MIN_REFETCH_MS } from './service-types'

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

/** Merge a completed fetch with a live-session reading, preventing same-window Claude rollbacks. */
export function mergeFetchAlongsideLive(options: {
  fresh: ProviderRateLimits
  before: ProviderRateLimits | null
  current: ProviderRateLimits | null
  claudeResetInFlight: boolean
  now: number
  applyStalePolicy: (
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ) => ProviderRateLimits
}): ProviderRateLimits {
  const { fresh, before, current, claudeResetInFlight, now, applyStalePolicy } = options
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
  const live = withoutResetWindows(current, now)
  const liveIsRecent = now - live.updatedAt < MIN_REFETCH_MS
  const isStaleClaudeRollback = (
    liveWin: ProviderRateLimits['session'],
    settledWin: ProviderRateLimits['session']
  ): boolean =>
    Boolean(
      fresh.provider === 'claude' &&
      !claudeResetInFlight &&
      liveIsRecent &&
      liveWin &&
      settledWin &&
      settledWin.usedPercent > 0 &&
      isStaleClaudeUsageWindow(liveWin, settledWin, now)
    )
  if (current === before) {
    const settled = applyStalePolicy(fresh, before)
    if (settled.status !== 'ok') {
      return settled
    }
    const keepSession = isStaleClaudeRollback(live.session, settled.session)
    const keepWeekly = isStaleClaudeRollback(live.weekly, settled.weekly)
    if (!keepSession && !keepWeekly) {
      return settled
    }
    return {
      ...settled,
      session: keepSession ? live.session : settled.session,
      weekly: keepWeekly ? live.weekly : settled.weekly,
      updatedAt: live.updatedAt,
      usageMetadata: {
        ...settled.usageMetadata,
        source: 'live-session',
        lastSuccessfulSource: 'live-session',
        readingAccount: live.usageMetadata?.readingAccount ?? settled.usageMetadata?.readingAccount
      }
    }
  }
  const settled = applyStalePolicy(fresh, live)
  const pickWindow = (
    liveWin: ProviderRateLimits['session'],
    beforeWin: ProviderRateLimits['session'] | undefined,
    settledWin: ProviderRateLimits['session']
  ) => {
    if (!liveWin) {
      return settledWin
    }
    // Stamping a retained window can copy it without recording a new sample.
    const inherited =
      liveWin === beforeWin ||
      (liveWin.observedAt !== undefined &&
        liveWin.observedAt === (beforeWin?.observedAt ?? before?.updatedAt) &&
        isSameClaudeUsageWindow(liveWin, beforeWin ?? null))
    return !inherited || isStaleClaudeRollback(liveWin, settledWin) ? liveWin : settledWin
  }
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
