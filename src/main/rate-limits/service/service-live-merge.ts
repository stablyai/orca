import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isCodexUsageSignInRequired } from '../../../shared/agent-accounts/codex/codex-auth-errors'
import { claudeWindowTime, isSameClaudeUsageReset } from '../providers/claude/claude-usage-window'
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
    if (!terminal || !observed) {
      return terminal
    }
    // The terminal can report fractional usage where OAuth rounds to a whole percent.
    return isSameClaudeUsageReset(terminal.resetsAt, observed.resetsAt) &&
      Math.abs(terminal.usedPercent - observed.usedPercent) <= 1
      ? terminal
      : null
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
  // Preparation can await credentials and proxy setup. The original dispatch stays with an
  // OAuth sample even when another cycle reuses it.
  const requestedAt =
    fresh.provider === 'claude'
      ? claudeWindowTime(fresh.session ?? fresh.weekly)?.requestedAt
      : undefined
  const fetchedObservedAt =
    fresh.provider === 'claude'
      ? Math.min(requestedAt ?? options.fetchedObservedAt ?? fresh.updatedAt, fresh.updatedAt)
      : (options.fetchedObservedAt ?? fresh.updatedAt)
  if (
    !current ||
    (current === before && fresh.provider !== 'claude') ||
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
  const keep = (kind: 'session' | 'weekly') => {
    const window = live[kind]
    if (!window || fresh.provider !== 'claude') {
      return Boolean(window && window !== before?.[kind])
    }
    const time = claudeWindowTime(window)
    // A mixed reading can carry a previous poll in the other slot. Only terminal evidence wins.
    if (!time) {
      return window !== before?.[kind]
    }
    if (time.requestedAt !== undefined) {
      return false
    }
    return (
      time.observedAt > fetchedObservedAt ||
      (time.observedAt === fetchedObservedAt && window !== before?.[kind])
    )
  }
  const keepSession = keep('session')
  const keepWeekly = keep('weekly')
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
