import { hasUsageData } from '../../../shared/agent-usage/display/usage-provider-windows'
import { isSameUsageSlot } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import { usageSignedOutAt } from '../../../shared/agent-usage/rate-limits/usage-sign-out'
import { RateLimitServiceLiveUsage } from './service-live-usage'
import { hasKnownProvenanceChange, withoutResetWindows } from './service-result-policy'
import {
  MIN_REFETCH_MS,
  normalizeClaudeConfigDir,
  type ActiveRateLimitProvider,
  type GatedUsageProvider,
  type ProviderUsagePolicy
} from './service-types'
import * as sibling from './service-sibling-provider-result'
import type { FetchAllCyclePrepared } from './full-cycle-prepared'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import type { NormalizedClaudeAccountSelectionTarget } from '../../claude-accounts/selection/runtime-selection'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  claudeOAuthUsageDisabledResult,
  isClaudeNonSubscriptionUsage
} from '../providers/claude/claude-usage-result'
import { readUserClaudeConfigDir } from '../../claude-accounts/profiles/claude-profile-paths'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'

import type {
  LiveUsageAccountResolver,
  LiveUsageProvider
} from '../../providers/accounts/provider-live-usage-accounts'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import { keepLiveClaudeOnMissingOAuthScope, mergeFetchAlongsideLive } from './service-live-merge'

type LiveUsageAccount = NonNullable<ReturnType<LiveUsageAccountResolver>>

export abstract class RateLimitServiceFetchPolicy extends RateLimitServiceLiveUsage {
  setLiveUsageAccountResolver(resolver: LiveUsageAccountResolver): void {
    this.resolveLiveUsageAccount = resolver
  }

  private bindUsage<T>(
    provider: LiveUsageProvider,
    home: string,
    receive: (event: T, slot: LiveUsageAccount) => void
  ): ((event: T) => void) | undefined {
    const launched = this.resolveLiveUsageAccount(provider, home)
    if (!launched?.account.accountId) {
      return undefined
    }
    return (event) => {
      if (
        !this.accountUsageDeltasEnabled() ||
        this.publicationStopped ||
        !this.isProviderUsageEnabled(provider)
      ) {
        return
      }
      const current = this.resolveLiveUsageAccount(provider, home)
      if (
        current?.account.accountId === launched.account.accountId &&
        current.credentialRevision === launched.credentialRevision
      ) {
        receive(event, current)
      }
    }
  }

  bindClaudeRateLimits(
    home: string,
    accountId: string
  ): ((event: ClaudeStatusLineRateLimits) => void) | undefined {
    return this.bindUsage<ClaudeStatusLineRateLimits>('claude', home, (event, slot) => {
      if (slot.account.accountId === accountId) {
        this.acceptLiveClaudeRateLimits(event, slot)
      }
    })
  }

  protected isClaudeOAuthUsageEnabled(): boolean {
    return this.claudeOAuthUsageEnabledResolver?.() ?? true
  }

  protected getProviderUsagePolicy(provider: GatedUsageProvider): ProviderUsagePolicy {
    return this.providerUsageGate.getPolicy(provider, this.usageViewers > 0)
  }

  protected isProviderUsageEnabled(provider: GatedUsageProvider): boolean {
    return this.providerUsageGate.isEnabled(provider, this.usageViewers > 0)
  }

  protected isProviderActiveForPolling(provider: ActiveRateLimitProvider): boolean {
    return this.providerUsageGate.isActiveForPolling(provider, this.usageViewers > 0)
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

  protected claudeUsageFetchSignal(signal: AbortSignal): AbortSignal {
    return AbortSignal.any([
      signal,
      this.claudeUsageAbortController.signal,
      this.providerUsageAbortSignal('claude')
    ])
  }

  protected claudeUsageWithoutOAuth(): ProviderRateLimits {
    const live = this.liveClaudeUsage ? withoutResetWindows(this.liveClaudeUsage, Date.now()) : null
    return live?.session || live?.weekly ? live : claudeOAuthUsageDisabledResult()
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

  // User refreshes can bypass automated Retry-After and interactive sign-in holds.
  protected shouldSkipAutomatedFetch(
    provider: ActiveRateLimitProvider,
    limits: ProviderRateLimits | null
  ): boolean {
    return (
      (provider === 'claude' || provider === 'antigravity' || provider === 'mistral-vibe') &&
      this.isRetryAfterActive(limits)
    )
  }

  protected resolveMistralVibeFetch(
    settled: sibling.SettledProviderResult | null,
    cycle: FetchAllCyclePrepared
  ): ProviderRateLimits | null {
    if (!this.isProviderUsageEnabled('mistral-vibe')) {
      return providerDisabledUsageSnapshot('mistral-vibe')
    }
    if (cycle.providerSignals['mistral-vibe'].aborted) {
      return this.state.mistralVibe
    }
    const previous = cycle.previousState.mistralVibe
    if (!settled) {
      // A Retry-After hold can outlast the monthly window.
      return previous && withoutResetWindows(previous, Date.now())
    }
    const fresh = sibling.settleSiblingProviderResult('mistral-vibe', settled)
    this.trackActiveFailureStreak('mistral-vibe', fresh)
    return this.applyStalePolicy(fresh, previous)
  }

  protected resolveClaudeFetchApply(
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ): ProviderRateLimits {
    if (!this.isClaudeOAuthUsageEnabled()) {
      return this.claudeUsageWithoutOAuth()
    }
    this.recordClaudeCheck(fresh)
    // Failed OAuth must preserve newer live display while forwarding Retry-After to the poll gate.
    const current = this.state.claude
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
    return keptLive ?? this.applyFetchAlongsideLive(fresh, previous, current)
  }

  /** Kept for the switcher, and a sign-out so automatic switching doesn't return to it. */
  protected hasOutgoingAccountUsage(provider: LiveUsageProvider, accountId: string): boolean {
    const reading = this.state[provider]
    const source =
      reading?.usageMetadata?.readingAccount ?? reading?.usageMetadata?.attemptedAccount
    return (
      !!reading &&
      (hasUsageData(reading) || usageSignedOutAt(reading) !== undefined) &&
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

  protected rememberClaudeAuthSnapshot(
    authPreparation: ClaudeRuntimeAuthPreparation | undefined,
    claudeGeneration: number,
    claudeTarget: NormalizedClaudeAccountSelectionTarget
  ): void {
    // A switch during resolver await invalidates attribution; never restore the outgoing configDir.
    if (
      claudeGeneration !== this.claudeFetchGeneration ||
      !this.isSameClaudeTarget(claudeTarget, this.claudeFetchTarget)
    ) {
      return
    }
    if (authPreparation?.provenance === 'profile:unavailable' || authPreparation?.usageError) {
      this.liveClaudeUsage = null
      this.lastClaudeAuthSnapshot = null
      return
    }
    const snapshot = {
      // System Default uses the user config folder without injecting a managed one.
      configDir: normalizeClaudeConfigDir(
        authPreparation?.envPatch.CLAUDE_CONFIG_DIR ??
          getClaudeProfileRouter()?.userConfigDir() ??
          readUserClaudeConfigDir(process.env)
      ),
      home: authPreparation?.configDir,
      provenance: authPreparation?.provenance ?? 'system',
      readingAccount: authPreparation?.readingAccount
    }
    if (
      this.liveClaudeUsage?.usageMetadata?.authProvenance !== snapshot.provenance ||
      (this.lastClaudeAuthSnapshot && snapshot.configDir !== this.lastClaudeAuthSnapshot.configDir)
    ) {
      this.liveClaudeUsage = null
    }
    const last = this.lastClaudeAuthSnapshot
    this.lastClaudeAuthSnapshot =
      last?.provenance === snapshot.provenance && last.configDir === snapshot.configDir
        ? { ...snapshot, checkedAt: last.checkedAt }
        : snapshot
  }

  protected claudeWatchConfigDir(
    authPreparation?: ClaudeRuntimeAuthPreparation
  ): string | null | undefined {
    return this.lastClaudeAuthSnapshot
      ? this.lastClaudeAuthSnapshot.configDir
      : authPreparation?.configDir
  }
}
