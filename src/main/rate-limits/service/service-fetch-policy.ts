import { RateLimitServiceFetchTargets } from './service-fetch-targets'
import { hasKnownProvenanceChange, withoutResetWindows } from './service-result-policy'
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

export abstract class RateLimitServiceFetchPolicy extends RateLimitServiceFetchTargets {
  private readonly livePublication = new WeakMap<
    ProviderRateLimits,
    { at: number; pending: boolean }
  >()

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

  protected applyFetchAlongsideLive(
    fresh: ProviderRateLimits,
    before: ProviderRateLimits | null,
    current: ProviderRateLimits | null
  ): ProviderRateLimits {
    if (
      !current ||
      current === before ||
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
      session: live.session ?? settled.session,
      weekly: live.weekly ?? settled.weekly,
      monthly: live.session || live.weekly ? settled.monthly : (live.monthly ?? settled.monthly),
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

  protected applyLiveUsage(
    reading: ProviderRateLimits,
    provider: 'claude' | 'codex',
    cacheId: string | null | undefined,
    previous: ProviderRateLimits | null | undefined
  ): void {
    if (cacheId) {
      const cache = provider === 'claude' ? this.inactiveClaudeCache : this.inactiveCodexCache
      cache.set(cacheId, reading)
    } else {
      this.activeFailureStreakByProvider[provider] = 0
      this.state = { ...this.state, [provider]: reading }
    }
    const last = previous && this.livePublication.get(previous)?.at
    if (last != null && reading.updatedAt >= last && reading.updatedAt - last < 1000) {
      // Keep the newest snapshot readable. The next report outside the burst can publish it.
      this.livePublication.set(reading, { at: last, pending: true })
      return
    }
    this.livePublication.set(reading, { at: reading.updatedAt, pending: false })
    this.pushToRenderer(true)
  }

  protected publishPendingLiveUsage(reading: ProviderRateLimits, now: number): void {
    const publication = this.livePublication.get(reading)
    if (publication?.pending && now - publication.at >= 1000) {
      this.livePublication.set(reading, { at: now, pending: false })
      this.pushToRenderer(true)
    }
  }
}
