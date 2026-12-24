import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isCodexUsageSignInRequired } from '../../../shared/agent-accounts/codex/codex-auth-errors'
import { isSameClaudeUsageWindow } from '../providers/claude/claude-usage-window'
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

/** A poll can supersede a terminal reading, but cannot supply a terminal-only fallback. */
export function reconcileLiveClaudeCache(
  liveClaudeUsage: ProviderRateLimits | null,
  settled: ProviderRateLimits,
  now: number
): ProviderRateLimits | null {
  if (!liveClaudeUsage) {
    return null
  }
  if (
    settled.status === 'unavailable' ||
    settled.usageMetadata?.failureKind === 'missing-credentials' ||
    isClaudeNonSubscriptionUsage(settled) ||
    hasKnownProvenanceChange(liveClaudeUsage, settled)
  ) {
    return null
  }
  if (settled.status !== 'ok') {
    return withoutResetWindows(liveClaudeUsage, now)
  }
  const live = withoutResetWindows(liveClaudeUsage, now)
  const keep = (kind: 'session' | 'weekly') => {
    const terminal = live[kind]
    // Compare with the merged window. In-flight terminal changes have already won over the poll.
    const observed = settled[kind]
    return observed && !isSameClaudeUsageWindow(terminal, observed) ? null : terminal
  }
  const session = keep('session')
  const weekly = keep('weekly')
  return session || weekly ? { ...live, session, weekly } : null
}

/** Merge a completed fetch with a live-session reading that arrived while the fetch was in flight. */
export function mergeFetchAlongsideLive(options: {
  fresh: ProviderRateLimits
  before: ProviderRateLimits | null
  current: ProviderRateLimits | null
  fetchedObservedAt?: number
  now: number
  applyStalePolicy: (
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ) => ProviderRateLimits
}): ProviderRateLimits {
  const { fresh, before, current, now, applyStalePolicy } = options
  const fetchedObservedAt = options.fetchedObservedAt ?? fresh.updatedAt
  if (
    !current ||
    current === before ||
    current.status !== 'ok' ||
    current.usageMetadata?.source !== 'live-session' ||
    current.updatedAt < fetchedObservedAt ||
    hasKnownProvenanceChange(current, fresh) ||
    fresh.status === 'unavailable' ||
    isClaudeNonSubscriptionUsage(fresh) ||
    (fresh.provider === 'codex' && isCodexUsageSignInRequired(fresh))
  ) {
    return applyStalePolicy(fresh, before)
  }
  const live = withoutResetWindows(current, now)
  const settled = applyStalePolicy(fresh, live)
  if (settled.status !== 'ok') {
    return settled
  }
  // Unchanged reports reuse the window object. A new one can return to the pre-fetch percentage.
  const keepSession = Boolean(live.session && live.session !== before?.session)
  const keepWeekly = Boolean(live.weekly && live.weekly !== before?.weekly)
  const keepMonthly = Boolean(live.monthly && live.monthly !== before?.monthly)
  if (!keepSession && !keepWeekly && !keepMonthly) {
    return settled
  }
  return {
    ...settled,
    session: keepSession ? live.session : settled.session,
    weekly: keepWeekly ? live.weekly : settled.weekly,
    monthly: keepMonthly ? live.monthly : settled.monthly,
    updatedAt: live.updatedAt,
    usageMetadata: {
      ...settled.usageMetadata,
      source: 'live-session',
      lastSuccessfulSource: 'live-session',
      readingAccount: live.usageMetadata?.readingAccount ?? settled.usageMetadata?.readingAccount
    }
  }
}
