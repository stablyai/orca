import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isCodexUsageSignInRequired } from '../../../shared/agent-accounts/codex/codex-auth-errors'
import {
  isSameClaudeUsageReset,
  isSameClaudeUsageWindow
} from '../providers/claude/claude-usage-window'
import { isClaudeNonSubscriptionUsage } from '../providers/claude/claude-usage-result'
import { hasKnownProvenanceChange, withoutResetWindows } from './service-result-policy'
import { MIN_REFETCH_MS } from './service-types'

// Repeating the same window refreshes the meter, but cannot prolong the lag guard.
export const liveSince = new WeakMap<NonNullable<ProviderRateLimits['session']>, number>()

/** A fresh report of a retained window is news even when its numbers match. */
export function replacesRetained(
  previous: Pick<ProviderRateLimits, 'session' | 'weekly'>,
  session: ProviderRateLimits['session'],
  weekly: ProviderRateLimits['session']
): boolean {
  return Boolean(
    (session && previous.session?.observedAt !== undefined) ||
    (weekly && previous.weekly?.observedAt !== undefined)
  )
}

/** A partial report does not refresh the observation time of the other windows. */
export function retainObservedWindow(
  window: ProviderRateLimits['session'] | undefined,
  at: number | undefined
): ProviderRateLimits['session'] {
  if (!window || window.observedAt !== undefined || at === undefined) {
    return window ?? null
  }
  const stamped = { ...window, observedAt: at }
  const since = liveSince.get(window)
  if (since !== undefined) {
    liveSince.set(stamped, since)
  }
  return stamped
}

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
  claudeResetInFlight: boolean
  now: number
  applyStalePolicy: (
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ) => ProviderRateLimits
}): ProviderRateLimits {
  const { fresh, before, current, claudeResetInFlight, now, applyStalePolicy } = options
  const checked = fresh.provider === 'claude' && fresh.status === 'ok'
  const changedAccount = hasKnownProvenanceChange(current, fresh)
  if (checked && current && !changedAccount) {
    for (const kind of ['session', 'weekly'] as const) {
      const previous = current[kind]
      const next = fresh[kind]
      const since = previous && liveSince.get(previous)
      if (since != null && next && isSameClaudeUsageWindow(previous, next)) {
        liveSince.set(next, since)
      }
    }
  }
  if (
    !current ||
    current.status !== 'ok' ||
    current.usageMetadata?.source !== 'live-session' ||
    changedAccount ||
    fresh.status === 'unavailable' ||
    isClaudeNonSubscriptionUsage(fresh) ||
    (fresh.provider === 'codex' && isCodexUsageSignInRequired(fresh))
  ) {
    return applyStalePolicy(fresh, before)
  }
  const live = withoutResetWindows(current, now)
  const reused = checked && fresh.updatedAt < (before?.updatedAt ?? 0)
  const isStaleClaudeRollback = (
    liveWin: ProviderRateLimits['session'],
    settledWin: ProviderRateLimits['session']
  ): boolean =>
    Boolean(
      checked &&
      !claudeResetInFlight &&
      liveWin &&
      settledWin &&
      settledWin.usedPercent > 0 &&
      liveWin.usedPercent > settledWin.usedPercent &&
      liveWin.usedPercent - settledWin.usedPercent <= 3 &&
      isSameClaudeUsageReset(liveWin.resetsAt, settledWin.resetsAt) &&
      now - (liveSince.get(liveWin) ?? live.updatedAt) < MIN_REFETCH_MS
    )
  const settled = applyStalePolicy(fresh, current === before ? before : live)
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
    return reused || !inherited || isStaleClaudeRollback(liveWin, settledWin) ? liveWin : settledWin
  }
  const session = pickWindow(live.session, before?.session, settled.session)
  const weekly = pickWindow(live.weekly, before?.weekly, settled.weekly)
  if (current === before && session === settled.session && weekly === settled.weekly) {
    return settled
  }
  return {
    ...settled,
    session,
    weekly,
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
