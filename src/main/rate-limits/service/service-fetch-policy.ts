import { isSameUsageSlot } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import { usageSignedOutAt } from '../../../shared/agent-usage/rate-limits/usage-sign-out'
import { RateLimitServiceClaudeAuth } from './service-claude-auth'
import { ClaudeRetryAfter, matchesClaudeTarget, sameClaudeTarget } from './claude-usage-target'
import type { FetchAllCyclePrepared } from './full-cycle-prepared'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import {
  hasKnownProvenanceChange,
  hasUsageWindows,
  withoutResetWindows
} from './service-result-policy'
import {
  MIN_REFETCH_MS,
  type ActiveRateLimitProvider,
  type ClaudeFetchOptions,
  type GatedUsageProvider,
  type ProviderUsagePolicy
} from './service-types'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  claudeOAuthUsageDisabledResult,
  claudeUsageUnavailable,
  isClaudeNonSubscriptionUsage
} from '../providers/claude/claude-usage-result'

import type { LiveUsageProvider } from '../../providers/accounts/provider-live-usage-accounts'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import { keepLiveClaudeOnMissingOAuthScope, mergeFetchAlongsideLive } from './service-live-merge'

export abstract class RateLimitServiceFetchPolicy extends RateLimitServiceClaudeAuth {
  protected readonly claudeRetryAfter = new ClaudeRetryAfter()

  protected settlePendingClaudeLoading(): void {
    if (this.state.claude?.status === 'fetching') {
      const claude = !this.isProviderUsageEnabled('claude')
        ? providerDisabledUsageSnapshot('claude')
        : this.isClaudeOAuthUsageEnabled()
          ? (this.heldClaudeUsage(null) ?? claudeUsageUnavailable())
          : this.claudeUsageWithoutOAuth()
      this.updateState({ ...this.state, claude })
    }
  }

  protected getProviderUsagePolicy(provider: GatedUsageProvider): ProviderUsagePolicy {
    return this.providerUsageGate.getPolicy(provider, this.usageViewers > 0)
  }

  protected isProviderActiveForPolling(provider: ActiveRateLimitProvider): boolean {
    return (
      this.providerUsageGate.isActiveForPolling(provider, this.usageViewers > 0) &&
      (provider !== 'claude' || !this.isClaudeFetchHeld(this.state.claude))
    )
  }

  protected providerUsageAbortSignal(provider: GatedUsageProvider): AbortSignal {
    return this.providerUsageGate.signal(provider)
  }

  protected providerUsageFetchSignal(
    provider: GatedUsageProvider,
    cycleSignal: AbortSignal
  ): AbortSignal {
    return this.providerUsageGate.fetchSignal(provider, cycleSignal)
  }

  protected abortProviderUsage(provider: GatedUsageProvider): void {
    this.providerUsageGate.abort(provider)
  }

  protected isCurrentInactiveClaudeAccount(accountId: string): boolean {
    return (this.inactiveClaudeAccountsResolver?.() ?? []).some(
      (account) => account.id === accountId
    )
  }

  protected isCurrentInactiveCodexAccount(accountId: string): boolean {
    return (this.inactiveCodexAccountsResolver?.() ?? []).some(
      (account) => account.id === accountId
    )
  }

  protected claudeUsageFetchSignal(
    signal: AbortSignal,
    providerSignal = this.providerUsageAbortSignal('claude')
  ): AbortSignal {
    return AbortSignal.any([signal, this.claudeUsageAbortController.signal, providerSignal])
  }

  protected claudeUsageWithoutOAuth(): ProviderRateLimits {
    const reading = this.claudeReadingForTarget(this.liveClaudeUsage)
    if (!reading) {
      return claudeOAuthUsageDisabledResult()
    }
    const live = withoutResetWindows(reading, Date.now())
    return live.session || live.weekly ? live : claudeOAuthUsageDisabledResult()
  }

  protected claudeStateAtCycleStart(limits: ProviderRateLimits | null): ProviderRateLimits {
    if (!this.isProviderUsageEnabled('claude')) {
      return limits?.updatedAt ? limits : providerDisabledUsageSnapshot('claude')
    }
    return this.isClaudeOAuthUsageEnabled()
      ? this.withFetchingStatus(limits, 'claude')
      : this.claudeUsageWithoutOAuth()
  }

  // Retry-After remains binding even when live posts restore ok display; early polls waste budget and prolong 429s.
  protected isRetryAfterActive(limits: ProviderRateLimits | null): boolean {
    return Boolean(limits?.usageMetadata?.retryAtMs && limits.usageMetadata.retryAtMs > Date.now())
  }

  // A live receipt preserves display, not proof of selected-account freshness.
  protected isLiveClaudeUsageFresh(limits: ProviderRateLimits | null): boolean {
    return Boolean(
      limits?.status === 'ok' &&
      limits.usageMetadata?.source === 'live-session' &&
      Date.now() - limits.updatedAt < MIN_REFETCH_MS
    )
  }

  // Claude's Retry-After and Antigravity's interactive sign-in hold bind automated checks; user refreshes may pass.
  protected shouldSkipAutomatedFetch(
    provider: ActiveRateLimitProvider,
    limits: ProviderRateLimits | null
  ): boolean {
    return provider === 'claude'
      ? this.isClaudeFetchHeld(limits)
      : provider === 'antigravity' && this.isRetryAfterActive(limits)
  }

  protected isClaudeFetchHeld(
    limits: ProviderRateLimits | null,
    auth?: ClaudeRuntimeAuthPreparation
  ): boolean {
    return (
      this.isRetryAfterActive(limits) ||
      !!this.claudeRetryAfter.get(
        auth?.readingAccount ?? this.resolvedClaudeTarget,
        auth?.provenance,
        this.selectedClaudeAccountId
      )
    )
  }

  protected heldClaudeUsage(
    previous: ProviderRateLimits | null,
    auth?: ClaudeRuntimeAuthPreparation
  ): ProviderRateLimits | null {
    if (!this.isClaudeOAuthUsageEnabled()) {
      return null
    }
    const target = auth?.readingAccount ?? this.resolvedClaudeTarget
    const held = this.claudeRetryAfter.get(target, auth?.provenance, this.selectedClaudeAccountId)
    if (this.isRetryAfterActive(previous) || (held && previous?.updatedAt)) {
      return previous
    }
    return held ?? null
  }

  protected queueClaudeDefaultRetry(
    target: FetchAllCyclePrepared['claudeTarget'],
    providerSignal: AbortSignal,
    options?: ClaudeFetchOptions
  ): void {
    if (
      target === this.claudeFetchTarget &&
      target.runtime === 'wsl' &&
      !target.wslDistro &&
      !options?.defaultRetry &&
      !providerSignal.aborted
    ) {
      this.claudeOnlyFetchQueued ||= {
        allowDisabled: options?.allowDisabled,
        defaultRetry: { generation: this.claudeFetchGeneration, providerSignal }
      }
    }
  }

  protected settleClaudeFetch(
    attempt: Pick<
      FetchAllCyclePrepared,
      'claudeGeneration' | 'claudeTarget' | 'claudeAuthPreparation' | 'claudeProvenance'
    >,
    latest: ClaudeRuntimeAuthPreparation | undefined,
    fresh: ProviderRateLimits,
    providerSignal: AbortSignal,
    options?: ClaudeFetchOptions
  ): boolean {
    // Both auth reads can name the old default if discovery changed during the last await.
    const current = this.reconcileClaudeTarget()
    const { claudeGeneration, claudeTarget, claudeAuthPreparation, claudeProvenance } = attempt
    const account = claudeAuthPreparation?.readingAccount
    const attempted =
      fresh.usageMetadata?.attemptedAccount ?? fresh.usageMetadata?.readingAccount ?? account
    // The first resolution of an unnamed target doesn't invalidate its generation.
    const discovered =
      !attempted &&
      current.wslDistro &&
      latest?.readingAccount &&
      matchesClaudeTarget(current, latest.readingAccount)
    if (claudeGeneration !== this.claudeFetchGeneration || discovered) {
      if (
        current.wslDistro &&
        current.wslDistro.toLowerCase() !== attempted?.wslDistro?.toLowerCase() &&
        this.isClaudeOAuthUsageEnabled() &&
        !this.isRetryAfterActive(fresh)
      ) {
        this.queueClaudeDefaultRetry(claudeTarget, providerSignal, options)
      }
      return false
    }
    if (
      !sameClaudeTarget(claudeTarget, this.claudeFetchTarget) ||
      claudeProvenance !== (latest?.provenance ?? 'system') ||
      ((account || latest?.readingAccount) && !isSameUsageSlot(account, latest?.readingAccount)) ||
      (attempted && !matchesClaudeTarget(current, attempted)) ||
      (!attempted && fresh.status === 'ok' && !matchesClaudeTarget(current, claudeTarget))
    ) {
      return false
    }
    this.trackWatchedProviderSettlement('claude', fresh)
    this.rememberUsageReadingAccount(
      'claude',
      claudeTarget,
      claudeAuthPreparation?.configDir,
      claudeProvenance
    )
    return true
  }

  protected resolveClaudeFetchApply(
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ): ProviderRateLimits {
    if (!this.isClaudeOAuthUsageEnabled()) {
      return this.claudeUsageWithoutOAuth()
    }
    this.lastClaudeCheckCompletedAt = fresh.updatedAt
    // Failed OAuth must preserve newer live display while forwarding Retry-After to the poll gate.
    const current = this.claudeReadingForTarget(this.state.claude)
    if (
      fresh.status !== 'ok' &&
      fresh.status !== 'unavailable' &&
      fresh.usageMetadata?.failureKind !== 'missing-credentials' &&
      !isClaudeNonSubscriptionUsage(fresh) &&
      current &&
      !hasKnownProvenanceChange(current, fresh) &&
      this.isLiveClaudeUsageFresh(current)
    ) {
      const retryAtMs = fresh.usageMetadata?.retryAtMs
      return retryAtMs
        ? { ...current, usageMetadata: { ...current.usageMetadata, retryAtMs } }
        : current
    }
    // Setup-token/no-OAuth-scope sign-ins can only update via live statusline; keep non-reset live windows.
    const keptLive = keepLiveClaudeOnMissingOAuthScope(fresh, current, Date.now())
    if (keptLive) {
      return keptLive
    }
    return this.applyFetchAlongsideLive(fresh, this.claudeReadingForTarget(previous), current)
  }

  /** Kept for the switcher, and a sign-out so automatic switching doesn't return to it. */
  protected hasOutgoingAccountUsage(provider: LiveUsageProvider, accountId: string): boolean {
    const reading = this.state[provider]
    const source =
      reading?.usageMetadata?.readingAccount ?? reading?.usageMetadata?.attemptedAccount
    return (
      !!reading &&
      (hasUsageWindows(reading) || usageSignedOutAt(reading) !== undefined) &&
      (!source || (source.accountId ?? HOST_SYSTEM_DEFAULT_USAGE_IDS[provider]) === accountId)
    )
  }

  protected mergeInactiveClaudeFetch(
    fresh: ProviderRateLimits,
    before: ProviderRateLimits | null,
    current: ProviderRateLimits | null,
    startedAt: number
  ): ProviderRateLimits {
    if (!current || current === before) {
      return this.applyStalePolicy(fresh, before)
    }
    const liveAccount = current.usageMetadata?.readingAccount
    const fetchedAccount = fresh.usageMetadata?.readingAccount
    if (
      fresh.status !== 'ok' ||
      current.status !== 'ok' ||
      current.usageMetadata?.source !== 'live-session' ||
      hasKnownProvenanceChange(current, fresh) ||
      (liveAccount && fetchedAccount && !isSameUsageSlot(liveAccount, fetchedAccount))
    ) {
      return current
    }
    // Completion does not timestamp the provider's sample. A reused reading can be older still.
    const fetchedObservedAt = Math.min(startedAt, fresh.updatedAt)
    if (current.updatedAt < fetchedObservedAt) {
      return this.applyStalePolicy(fresh, before)
    }
    const live = withoutResetWindows(current, Date.now())
    // Native receipts only observe session/weekly. The shared merge distinguishes those changes
    // from inherited windows and retains fetched-only fields such as Fable and the plan.
    return this.applyFetchAlongsideLive(
      {
        ...fresh,
        fableWeekly: fresh.fableWeekly === undefined ? live.fableWeekly : fresh.fableWeekly,
        planType: fresh.planType === undefined ? live.planType : fresh.planType,
        usageMetadata: {
          authProvenance: live.usageMetadata?.authProvenance,
          ...fresh.usageMetadata
        }
      },
      before,
      live
    )
  }

  protected applyFetchAlongsideLive(
    fresh: ProviderRateLimits,
    before: ProviderRateLimits | null,
    current: ProviderRateLimits | null
  ): ProviderRateLimits {
    return mergeFetchAlongsideLive({
      fresh,
      before,
      current,
      claudeResetInFlight: this.claudeResetInFlight,
      now: Date.now(),
      applyStalePolicy: (next, prev) => this.applyStalePolicy(next, prev)
    })
  }
}
