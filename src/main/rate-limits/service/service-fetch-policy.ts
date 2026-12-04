import { isSameUsageSlot } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import { RateLimitServiceLiveUsage } from './service-live-usage'
import {
  hasKnownProvenanceChange,
  hasUsageWindows,
  withoutResetWindows
} from './service-result-policy'
import {
  MIN_REFETCH_MS,
  normalizeClaudeConfigDir,
  type ActiveRateLimitProvider,
  type GatedUsageProvider,
  type ProviderUsagePolicy
} from './service-types'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import type { NormalizedClaudeAccountSelectionTarget } from '../../claude-accounts/selection/runtime-selection'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { claudeOAuthUsageDisabledResult } from '../providers/claude/claude-usage-result'
import { readUserClaudeConfigDir } from '../../claude-accounts/profiles/claude-profile-paths'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { isCodexUsageSignInRequired } from '../../../shared/agent-accounts/codex/codex-auth-errors'

import type {
  LiveUsageAccountResolver,
  LiveUsageProvider
} from '../../providers/accounts/provider-live-usage-accounts'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import { tagAccountRateLimitsRevision } from '../providers/codex/codex-rate-limit-window-classification'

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
    const { accountId } = launched.account
    const rev = launched.credentialRevision
    const reporter = (event: T) => {
      if (
        !this.accountUsageDeltasEnabled() ||
        this.publicationStopped ||
        !this.isProviderUsageEnabled(provider)
      ) {
        return
      }
      const cur = this.resolveLiveUsageAccount(provider, home)
      if (cur?.account.accountId === accountId && cur.credentialRevision === rev) {
        receive(event, cur)
      }
    }
    return rev !== undefined ? tagAccountRateLimitsRevision(reporter, String(rev)) : reporter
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

  bindCodexRateLimits(home: string): ((event: unknown) => void) | undefined {
    return this.bindUsage<unknown>('codex', home, (event, slot) => {
      this.acceptLiveCodexRateLimits(event, slot, home)
    })
  }

  protected resolvedProviderCheckedAt(
    provider: ActiveRateLimitProvider,
    limits: ProviderRateLimits
  ) {
    return provider === 'claude'
      ? this.lastClaudeCheckCompletedAt
      : provider === 'codex'
        ? this.lastCodexCheckCompletedAt
        : limits.updatedAt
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

  protected inactiveReadingApplied(
    provider: 'claude' | 'codex',
    accountId: string,
    reading: ProviderRateLimits,
    forSwitch: boolean
  ): void {
    if (reading.usageMetadata?.readingAccount?.runtime === 'host') {
      this.notifySwitchUsage(provider)
    }
    if (forSwitch) {
      this.publishAccountUsage(
        { provider, accountId, rateLimits: reading, isFetching: false },
        true
      )
    }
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

  protected claudeUsageFetchSignal(signal: AbortSignal, allowDisabled = false): AbortSignal {
    const signals = [signal, this.claudeUsageAbortController.signal]
    return AbortSignal.any(
      allowDisabled ? signals : [...signals, this.providerUsageAbortSignal('claude')]
    )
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

  // Claude's Retry-After and Antigravity's interactive sign-in hold bind automated checks; user refreshes may pass.
  protected shouldSkipAutomatedFetch(
    provider: ActiveRateLimitProvider,
    limits: ProviderRateLimits | null
  ): boolean {
    return (provider === 'claude' || provider === 'antigravity') && this.isRetryAfterActive(limits)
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
    const current = this.state.claude
    if (fresh.status !== 'ok' && current && this.isLiveClaudeUsageFresh(current)) {
      const retryAtMs = fresh.usageMetadata?.retryAtMs
      return retryAtMs
        ? { ...current, usageMetadata: { ...current.usageMetadata, retryAtMs } }
        : current
    }
    return this.applyFetchAlongsideLive(fresh, previous, current)
  }

  protected hasOutgoingAccountUsage(provider: LiveUsageProvider, accountId: string): boolean {
    const reading = this.state[provider]
    const source = reading?.usageMetadata?.readingAccount
    const existing = (
      provider === 'claude' ? this.inactiveClaudeCache : this.inactiveCodexCache
    ).get(accountId)
    return (
      !!reading &&
      hasUsageWindows(reading) &&
      (!source || (source.accountId ?? HOST_SYSTEM_DEFAULT_USAGE_IDS[provider]) === accountId) &&
      (!existing || existing.status !== 'ok' || reading.updatedAt > existing.updatedAt)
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
    if (
      !current ||
      current === before ||
      current.status !== 'ok' ||
      current.usageMetadata?.source !== 'live-session' ||
      hasKnownProvenanceChange(current, fresh) ||
      fresh.status === 'unavailable' ||
      (fresh.provider === 'codex' && isCodexUsageSignInRequired(fresh))
    ) {
      return this.applyStalePolicy(fresh, before)
    }
    // The request was already running when the provider sent these windows.
    const live = withoutResetWindows(current, Date.now())
    const settled = this.applyStalePolicy(fresh, live)
    return {
      ...settled,
      session: live.session && live.session !== before?.session ? live.session : settled.session,
      weekly: live.weekly && live.weekly !== before?.weekly ? live.weekly : settled.weekly,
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
    this.lastClaudeAuthSnapshot = snapshot
  }
}
