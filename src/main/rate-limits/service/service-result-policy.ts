import type {
  RateLimitWindow,
  ProviderRateLimits
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isSameUsageSlot } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import { usageSignedOutAt } from '../../../shared/agent-usage/rate-limits/usage-sign-out'
import {
  isCodexUsageSignInRequired,
  isCodexUsageUnavailable
} from '../../../shared/agent-accounts/codex/codex-auth-errors'
import {
  isClaudeUsageWaitingForClaude,
  isCodexUsageWaitingForCodex
} from '../../../shared/agent-usage/status-copy/usage-waiting-for-cli'
import { RateLimitServiceFetchControl } from './service-fetch-control'
import { isClaudeNonSubscriptionUsage } from '../providers/claude/claude-usage-result'
import {
  isApiSpendProvider,
  isSameApiSpend,
  readApiSpend,
  type ApiSpendProvider
} from './api-spend'
import type { CopilotUsageHost } from './service-copilot-usage-fetch'
import {
  INDIVIDUALLY_REFRESHABLE_PROVIDERS,
  LONG_STALE_THRESHOLD_MS,
  MAX_ACTIVE_FAILURE_STREAK,
  STALE_THRESHOLD_MS,
  type ActiveRateLimitProvider
} from './service-types'

export function hasUsageWindows(limits: ProviderRateLimits): boolean {
  return Boolean(
    limits.session ||
    limits.weekly ||
    limits.fableWeekly ||
    limits.monthly ||
    (limits.buckets && limits.buckets.length > 0) ||
    limits.prepaidBalance
  )
}

// Another runtime's or login's last reading must not stand in for this one's failure.
export function hasKnownProvenanceChange(
  previous: ProviderRateLimits | null,
  fresh: ProviderRateLimits
): boolean {
  const previousProvenance = previous?.usageMetadata?.authProvenance
  const freshProvenance = fresh.usageMetadata?.authProvenance
  const previousSlot =
    previous?.usageMetadata?.readingAccount ?? previous?.usageMetadata?.attemptedAccount
  const freshSlot = fresh.usageMetadata?.attemptedAccount
  return (
    (previousProvenance !== undefined &&
      freshProvenance !== undefined &&
      previousProvenance !== freshProvenance) ||
    (previousSlot !== undefined &&
      freshSlot !== undefined &&
      !isSameUsageSlot(previousSlot, freshSlot))
  )
}

// Why: a window past its reset no longer describes the account, and 0% would hide use on another device.
export function withoutResetWindows(limits: ProviderRateLimits, now: number): ProviderRateLimits {
  const isCurrent = (window: RateLimitWindow): boolean =>
    typeof window.resetsAt !== 'number' || window.resetsAt > now
  const current = (window: RateLimitWindow | null | undefined): RateLimitWindow | null =>
    window && isCurrent(window) ? window : null
  return {
    ...limits,
    session: current(limits.session),
    weekly: current(limits.weekly),
    ...(limits.fableWeekly ? { fableWeekly: current(limits.fableWeekly) } : {}),
    ...(limits.monthly ? { monthly: current(limits.monthly) } : {}),
    ...(limits.buckets ? { buckets: limits.buckets.filter(isCurrent) } : {})
  }
}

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

export abstract class RateLimitServiceResultPolicy extends RateLimitServiceFetchControl {
  protected applyStalePolicy(
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ): ProviderRateLimits {
    return this.withApiSpend(
      withSignOutVerdict(this.mergeWithPrevious(fresh, previous), fresh, previous),
      previous
    )
  }

  /** API-key readings keep the last spend while a fresh read runs; every other reading drops it. */
  private withApiSpend(
    result: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ): ProviderRateLimits {
    if (result.usageMetadata?.apiKeyBilling && isApiSpendProvider(result.provider)) {
      void this.refreshApiSpend(result.provider)
      return { ...result, apiSpend: previous?.apiSpend ?? null }
    }
    if (result.apiSpend === undefined) {
      return result
    }
    const { apiSpend: _dropped, ...rest } = result
    return rest
  }

  private async refreshApiSpend(provider: ApiSpendProvider): Promise<void> {
    const apiSpend = await readApiSpend(provider)
    const current = this.state[provider]
    // The slot may have moved on to a subscription login while the read ran.
    if (!current?.usageMetadata?.apiKeyBilling || isSameApiSpend(current.apiSpend, apiSpend)) {
      return
    }
    this.updateState({ ...this.state, [provider]: { ...current, apiSpend } })
  }

  private mergeWithPrevious(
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

    // Unavailability, a signed-out or API-key Claude setup, and a rejected or usage-less Codex login clear prior windows.
    if (
      fresh.status === 'unavailable' ||
      (fresh.provider === 'claude' && fresh.usageMetadata?.failureKind === 'missing-credentials') ||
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
    // Only these lapsed tokens renew themselves when their CLI next runs; others may be a real expiry.
    const staleThresholdMs =
      failureKind === 'rate-limited' ||
      (fresh.provider === 'kimi' && failureKind === 'delegated-refresh-required') ||
      isClaudeUsageWaitingForClaude(fresh) ||
      isCodexUsageWaitingForCodex(fresh)
        ? LONG_STALE_THRESHOLD_MS
        : STALE_THRESHOLD_MS
    const now = Date.now()
    if (now - previous.updatedAt > staleThresholdMs) {
      return fresh
    }

    const current = withoutResetWindows(previous, now)
    if (!hasUsageWindows(current)) {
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
        // Error kind and attempt belong to this failure, not an older snapshot.
        failureKind: fresh.usageMetadata?.failureKind,
        attemptedAccount: fresh.usageMetadata?.attemptedAccount,
        authFailureAccount: fresh.usageMetadata?.authFailureAccount,
        lastSuccessfulSource:
          previous.usageMetadata?.lastSuccessfulSource ?? previous.usageMetadata?.source
      }
    }
  }

  protected trackActiveFailureStreak(
    provider: ActiveRateLimitProvider,
    fresh: ProviderRateLimits
  ): void {
    if (fresh.status === 'error') {
      if (!INDIVIDUALLY_REFRESHABLE_PROVIDERS.has(provider)) {
        this.lastActiveFailureRetryAtByProvider[provider] = Date.now()
      }
      this.activeFailureStreakByProvider[provider] = Math.min(
        this.activeFailureStreakByProvider[provider] + 1,
        MAX_ACTIVE_FAILURE_STREAK
      )
      return
    }
    if (fresh.status === 'ok' || fresh.status === 'unavailable') {
      this.activeFailureStreakByProvider[provider] = 0
    }
  }

  protected withFetchingStatus(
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

  protected copilotUsageHost(): CopilotUsageHost {
    return {
      isEnabled: () => this.providerUsageGate.isEnabled('copilot', this.usageViewers > 0),
      providerSignal: () => this.providerUsageGate.signal('copilot'),
      getCurrent: () => this.state.copilot,
      setCurrent: (copilot) => this.updateState({ ...this.state, copilot }),
      getConfigured: () => this.copilotAuthConfigured,
      setConfigured: (configured) => {
        this.copilotAuthConfigured = configured
      },
      withFetchingStatus: (prev) => this.withFetchingStatus(prev, 'copilot'),
      applyStalePolicy: (fresh, prev) => this.applyStalePolicy(fresh, prev),
      trackFailureStreak: (reading) => this.trackActiveFailureStreak('copilot', reading)
    }
  }
}
