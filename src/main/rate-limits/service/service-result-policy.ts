import type {
  ProviderRateLimits,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { validResetAt } from '#shared/agent-usage/rate-limits/rate-limit-reset-format'
import { overageCarriesTurns } from '#shared/agent-usage/rate-limits/rate-limit-spent-windows'
import { isUnattributedAntigravityReading } from '#shared/agent-usage/rate-limits/antigravity-unconfirmed-usage'
import { withoutResetWindows } from '#shared/agent-usage/rate-limits/without-reset-windows'
import { hasUsageData } from '#shared/agent-usage/display/usage-provider-windows'
import { isSameUsageSlot } from '#shared/agent-usage/rate-limits/account-usage-observations'
import {
  hasNoClaudePlan,
  usageLoginRefusedAt,
  usageSignedOutAt
} from '#shared/agent-usage/rate-limits/usage-sign-out'
import {
  isCodexUsageSignInRequired,
  isCodexUsageUnavailable
} from '#shared/agent-accounts/codex/codex-auth-errors'
import {
  isClaudeUsageWaitingForClaude,
  isCodexUsageWaitingForCodex
} from '#shared/agent-usage/status-copy/usage-waiting-for-cli'
import {
  isWslDistroNotRunningRefusal,
  wslNotRunningRefusalDistro
} from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { isClaudeNonSubscriptionUsage } from '../providers/claude/claude-usage-result'
import {
  LONG_STALE_THRESHOLD_MS,
  STALE_THRESHOLD_MS,
  type ActiveRateLimitProvider
} from './service-types'

// Another runtime's or login's last reading must not stand in for this one's failure.
export function hasKnownProvenanceChange(
  previous: ProviderRateLimits | null,
  fresh: ProviderRateLimits
): boolean {
  const previousProvenance = previous?.usageMetadata?.authProvenance
  const freshProvenance = fresh.usageMetadata?.authProvenance
  const previousLogin = previous?.usageMetadata?.loginIdentity
  const freshLogin = fresh.usageMetadata?.loginIdentity
  const previousSlot =
    previous?.usageMetadata?.readingAccount ?? previous?.usageMetadata?.attemptedAccount
  const freshSlot = fresh.usageMetadata?.attemptedAccount
  const previousTeam = previous?.usageMetadata?.teamProvenance
  const attemptedTeam = fresh.usageMetadata?.attemptedTeamProvenance
  const refusedDistro = wslNotRunningRefusalDistro(fresh.error)
  return (
    (previousLogin !== undefined && freshLogin !== undefined && previousLogin !== freshLogin) ||
    (previousProvenance !== undefined &&
      freshProvenance !== undefined &&
      previousProvenance !== freshProvenance &&
      // A stopped distro can omit a saved login, but must still flag an unreadable vault.
      !(
        refusedDistro !== null &&
        !isUnattributedAntigravityReading(previous) &&
        previousProvenance.startsWith(`${freshProvenance}:`)
      )) ||
    // Windows' default distro can change under a kept reading; a WSL slot without a name can't tell.
    (previousSlot !== undefined &&
      refusedDistro !== null &&
      (previousSlot.runtime === 'host' || previousSlot.wslDistro !== null) &&
      previousSlot.wslDistro?.toLowerCase() !== refusedDistro) ||
    (previousSlot !== undefined &&
      freshSlot !== undefined &&
      !isSameUsageSlot(previousSlot, freshSlot)) ||
    (previousTeam !== undefined && attemptedTeam !== undefined && previousTeam !== attemptedTeam)
  )
}

export { withoutResetWindows }

/** Only an ok reading or a new sign-out replaces a login's sign-out; a later network error keeps it. */
export function withSignOutVerdict(
  result: ProviderRateLimits,
  fresh: ProviderRateLimits,
  previous: ProviderRateLimits | null
): ProviderRateLimits {
  const signedOutAt =
    fresh.status === 'ok'
      ? undefined
      : (usageSignedOutAt(fresh) ??
        (previous && !hasKnownProvenanceChange(previous, fresh)
          ? usageSignedOutAt(previous)
          : undefined))
  if (signedOutAt !== undefined) {
    return { ...result, usageMetadata: { ...result.usageMetadata, signedOutAt } }
  }
  if (result.usageMetadata?.signedOutAt === undefined) {
    return result
  }
  const { signedOutAt: _dropped, ...metadata } = result.usageMetadata
  return { ...result, usageMetadata: metadata }
}

/** A failed read keeps the last reading of the same login on show until it is too old. */
export function applyStalePolicy(
  fresh: ProviderRateLimits,
  previous: ProviderRateLimits | null
): ProviderRateLimits {
  return withSignOutVerdict(mergeWithPrevious(fresh, previous), fresh, previous)
}

/** A failed read says nothing about usage, so a switch still sees a full account until its reset. */
export function keepKnownFullReading(
  failed: ProviderRateLimits,
  previous: ProviderRateLimits | null
): ProviderRateLimits {
  const now = Date.now()
  if (
    failed.status !== 'error' ||
    previous?.status !== 'ok' ||
    usageLoginRefusedAt(failed, now) !== undefined ||
    hasKnownProvenanceChange(previous, failed) ||
    ![previous.session, previous.weekly, previous.monthly, previous.fableWeekly].some(
      (window) => window && window.usedPercent >= 100 && (window.resetsAt ?? 0) > now
    )
  ) {
    return failed
  }
  const retryAtMs = failed.usageMetadata?.retryAtMs
  return retryAtMs === undefined
    ? previous
    : { ...previous, usageMetadata: { ...previous.usageMetadata, retryAtMs } }
}

function spentFutureWindow(
  window: RateLimitWindow | null | undefined,
  now: number
): RateLimitWindow | null {
  if (!window || !(window.usedPercent >= 100)) {
    return null
  }
  const resetAt = validResetAt(window.resetsAt)
  return resetAt !== null && resetAt > now ? window : null
}

function retainPreviousForError(
  fresh: ProviderRateLimits,
  previous: ProviderRateLimits,
  staleThresholdMs: number,
  now: number
): ProviderRateLimits | null {
  if (now - previous.updatedAt <= staleThresholdMs) {
    const current = withoutResetWindows(previous, now)
    return hasUsageData(current) ? current : null
  }
  if (fresh.provider !== 'claude' || overageCarriesTurns(previous.extraUsage)) {
    return null
  }
  const session = spentFutureWindow(previous.session, now)
  const weekly = spentFutureWindow(previous.weekly, now)
  const fableWeekly =
    previous.fableWeekly === undefined ? undefined : spentFutureWindow(previous.fableWeekly, now)
  const monthly =
    previous.monthly === undefined ? undefined : spentFutureWindow(previous.monthly, now)
  if (!session && !weekly && !fableWeekly && !monthly) {
    return null
  }
  return {
    ...previous,
    session,
    weekly,
    ...(fableWeekly !== undefined ? { fableWeekly } : {}),
    ...(monthly !== undefined ? { monthly } : {}),
    extraUsage: null
  }
}

function mergeWithPrevious(
  fresh: ProviderRateLimits,
  previous: ProviderRateLimits | null
): ProviderRateLimits {
  if (fresh.status === 'ok') {
    return {
      ...fresh,
      usageMetadata: {
        ...fresh.usageMetadata,
        lastSuccessfulSource:
          fresh.usageMetadata?.source ?? fresh.usageMetadata?.lastSuccessfulSource
      }
    }
  }

  // Unavailability, a signed-out, plan-less or API-key Claude setup, and a rejected or usage-less Codex login clear prior windows.
  const stoppedDistro = isWslDistroNotRunningRefusal(fresh.error)
  if (
    (fresh.status === 'unavailable' && !stoppedDistro) ||
    (fresh.provider === 'claude' &&
      (fresh.usageMetadata?.failureKind === 'missing-credentials' || hasNoClaudePlan(fresh))) ||
    isCodexUsageSignInRequired(fresh) ||
    isCodexUsageUnavailable(fresh) ||
    isClaudeNonSubscriptionUsage(fresh)
  ) {
    return fresh
  }

  if (!previous || hasKnownProvenanceChange(previous, fresh)) {
    return fresh
  }

  const failureKind = fresh.usageMetadata?.failureKind
  const freshLogin = fresh.usageMetadata?.loginIdentity
  const isSameKnownLogin =
    freshLogin !== undefined && freshLogin === previous.usageMetadata?.loginIdentity
  if (
    fresh.usageMetadata?.grokPlanRefused &&
    (!isSameKnownLogin || previous.usageMetadata?.lastSuccessfulSource === 'cli')
  ) {
    return fresh
  }
  // Only these lapsed tokens renew themselves when their CLI next runs; others may be a real expiry.
  const staleThresholdMs =
    failureKind === 'rate-limited' ||
    ((fresh.provider === 'kimi' || fresh.provider === 'mistral-vibe' || isSameKnownLogin) &&
      failureKind === 'delegated-refresh-required') ||
    isClaudeUsageWaitingForClaude(fresh) ||
    isCodexUsageWaitingForCodex(fresh)
      ? LONG_STALE_THRESHOLD_MS
      : STALE_THRESHOLD_MS
  const current = retainPreviousForError(fresh, previous, staleThresholdMs, Date.now())
  if (!current) {
    return fresh
  }

  // Preserve recent display through transient errors until stale expiry, avoiding empty-bar flashes.
  return {
    ...current,
    error: fresh.error,
    status: 'error',
    usageMetadata: {
      ...previous.usageMetadata,
      ...fresh.usageMetadata,
      // The kept windows still belong to the login that was read, not to the one that failed.
      loginIdentity: previous.usageMetadata?.loginIdentity,
      // Error kind and attempt belong to this failure, not an older snapshot.
      ...(stoppedDistro && previous.usageMetadata?.authProvenance
        ? { authProvenance: previous.usageMetadata.authProvenance }
        : {}),
      failureKind: stoppedDistro ? undefined : fresh.usageMetadata?.failureKind,
      refreshNeedsGhSetup: fresh.usageMetadata?.refreshNeedsGhSetup,
      attemptedAccount: fresh.usageMetadata?.attemptedAccount,
      authFailureAccount: fresh.usageMetadata?.authFailureAccount,
      lastSuccessfulSource:
        previous.usageMetadata?.lastSuccessfulSource ?? previous.usageMetadata?.source
    }
  }
}

export function withFetchingStatus(
  current: ProviderRateLimits | null,
  provider: ActiveRateLimitProvider
): ProviderRateLimits {
  if (!current) {
    return {
      provider,
      session: null,
      weekly: null,
      updatedAt: 0,
      error: null,
      status: 'fetching'
    }
  }
  // Keep settled chips visible during background retries to avoid loading/error flashes.
  if (current.status === 'ok' || current.status === 'error' || current.status === 'unavailable') {
    return current
  }
  return { ...current, status: 'fetching' }
}
