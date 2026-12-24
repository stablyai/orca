import type { BrowserWindow } from 'electron'
import { RateLimitServiceTargetUsageRead } from './service-target-usage-read'
import {
  bindRateLimitWindowListeners,
  readPersistedCredentialFlags
} from './service-window-lifecycle'
import {
  type CodexAccountSelectionTarget,
  normalizeCodexAccountSelectionTarget
} from '../../../shared/agent-accounts/codex/codex-selection-lane'
import {
  MIN_REFETCH_MS,
  type CodexHomePathResolver,
  type KimiHomeResolver,
  type ClaudeAuthPreparationResolver,
  type OpenCodeGoRateLimitConfig,
  type MiniMaxRateLimitConfig,
  type ClaudeOAuthUsageEnabledResolver,
  type MuseUsageEnabledResolver,
  type ProviderUsagePolicyResolver,
  type ZcodePlanRateLimitConfig,
  type DeepSeekRateLimitConfig,
  type GeminiCliOAuthEnabledResolver,
  type InactiveCodexAccountInfo
} from './service-types'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { withoutExpiredMuseWeekly } from './service-muse-usage-fetch'
import {
  localAccountRuntimeTargetKey,
  type LocalAccountRuntimeTarget
} from '../../../shared/agent-accounts/local-account-runtime'
import {
  type ClaudeAccountSelectionTarget,
  normalizeClaudeAccountSelectionTarget
} from '../../claude-accounts/selection/runtime-selection'
import type { InactiveClaudeAccount } from '../providers/claude/claude-managed-account-usage'
import type { RateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeUsageProxySettings } from '../providers/claude/claude-settings-proxy'
import type { AccountStreamUsage } from './service-publication'
import { withCodexUsageRetry } from '../providers/codex/codex-usage-refresh-retry'

export class RateLimitService extends RateLimitServiceTargetUsageRead {
  /** A person's Codex refresh: a held Codex login it checks may send once more. */
  refreshCodexForUser = (target?: CodexAccountSelectionTarget): Promise<RateLimitState> =>
    withCodexUsageRetry(() => this.refreshCodexForTarget(target, true))

  private lastOwnerReturnAt = Number.NEGATIVE_INFINITY

  refreshOnOwnerReturn(): Promise<void> {
    const now = Date.now()
    const elapsed = now - this.lastOwnerReturnAt
    // Admit and restamp after a backward clock change.
    if (elapsed >= 0 && elapsed < MIN_REFETCH_MS) {
      return Promise.resolve()
    }
    this.lastOwnerReturnAt = now
    return this.refreshIfWatched()
  }

  setCodexHomePathResolver(resolver: CodexHomePathResolver): void {
    this.codexHomePathResolver = resolver
  }

  setCodexFetchTarget(target?: CodexAccountSelectionTarget): void {
    const next = normalizeCodexAccountSelectionTarget(target)
    if (!this.isSameCodexTarget(this.codexFetchTarget, next)) {
      this.credentialChangeWatcher.clear('codex')
    }
    this.codexFetchTarget = next
  }

  setKimiHomeResolver(resolver: KimiHomeResolver): void {
    this.kimiUsage.homeResolver = resolver
    this.credentialChangeWatcher.clear('kimi')
  }

  setClaudeAuthPreparationResolver(resolver: ClaudeAuthPreparationResolver): void {
    this.claudeAuthPreparationResolver = resolver
  }

  setClaudeFetchTarget(target?: ClaudeAccountSelectionTarget): void {
    const next = normalizeClaudeAccountSelectionTarget(target)
    if (!this.isSameClaudeTarget(this.claudeFetchTarget, next)) {
      this.credentialChangeWatcher.clear('claude')
    }
    this.claudeFetchTarget = next
  }

  setOpenCodeGoConfigResolver(
    resolver: () => OpenCodeGoRateLimitConfig,
    apiKeyResolver?: () => string | null | Promise<string | null>
  ): void {
    this.openCodeGoUsage.configResolver = resolver
    this.openCodeGoUsage.apiKeyResolver = apiKeyResolver ?? null
  }
  setMiniMaxConfigResolver(
    resolver: () => MiniMaxRateLimitConfig | Promise<MiniMaxRateLimitConfig>
  ): void {
    this.miniMaxUsage.configResolver = resolver
  }
  setZcodePlanConfigResolver(
    resolver: () => ZcodePlanRateLimitConfig | Promise<ZcodePlanRateLimitConfig>
  ): void {
    this.zcodeUsage.configResolver = resolver
  }
  setGeminiCliOAuthEnabledResolver(resolver: GeminiCliOAuthEnabledResolver): void {
    this.geminiCliOAuthEnabledResolver = resolver
  }
  setDeepSeekConfigResolver(
    resolver: () => DeepSeekRateLimitConfig | Promise<DeepSeekRateLimitConfig>
  ): void {
    this.deepSeekUsage.configResolver = resolver
  }

  async refreshDeepSeek(): Promise<RateLimitState> {
    await this.fetchDeepSeekOnly({ force: true })
    return this.getState()
  }

  setClaudeOAuthUsageEnabledResolver(resolver: ClaudeOAuthUsageEnabledResolver): void {
    this.claudeOAuthUsageEnabledResolver = resolver
  }

  // Retain only readings actually received from the terminal feed.
  discardClaudeOAuthUsage(): void {
    this.claudeUsageAbortController.abort()
    this.claudeUsageAbortController = new AbortController()
    this.claudeFetchGeneration += 1
    this.inactiveClaudeAccountsGeneration += 1
    this.inactiveClaudeCache.clear()
    this.inactiveClaudeFetching.clear()
    this.lastInactiveClaudeFetchAt = 0
    this.lastClaudeCheckCompletedAt = null
    this.activeFailureStreakByProvider.claude = 0
    this.providerUsageGate.clearSuspendedReading('claude')
    if (!this.isProviderUsageEnabled('claude')) {
      this.updateState({ ...this.state, claude: providerDisabledUsageSnapshot('claude') })
      return
    }
    this.updateState({ ...this.state, claude: this.claudeUsageWithoutOAuth() })
    if (!this.lastClaudeAuthSnapshot) {
      void this.fetchClaudeOnly({ force: true })
    }
  }

  setMuseUsageEnabledResolver(resolver: MuseUsageEnabledResolver): void {
    this.providerUsageGate.setMuseUsageEnabledResolver(resolver)
  }

  setProviderUsagePolicyResolver(resolver: ProviderUsagePolicyResolver): void {
    this.providerUsageGate.setProviderUsagePolicyResolver(resolver)
    this.reconcileProviderUsage()
  }

  setAntigravityFetchTarget(target: LocalAccountRuntimeTarget): void {
    const changed =
      localAccountRuntimeTargetKey(this.antigravityFetchTarget) !==
      localAccountRuntimeTargetKey(target)
    this.antigravityFetchTarget = target
    if (!changed) {
      return
    }
    this.abortAntigravityUsageFetch()
    this.antigravityFetchGeneration += 1
    this.antigravitySnapshotGeneration += 1
    this.antigravityAccounts = []
    this.activeFailureStreakByProvider.antigravity = 0
    this.providerUsageGate.clearSuspendedReading('antigravity')
    const nextAntigravity = this.isProviderUsageEnabled('antigravity')
      ? null
      : providerDisabledUsageSnapshot('antigravity')
    if (this.state.antigravity !== nextAntigravity) {
      this.updateState({ ...this.state, antigravity: nextAntigravity })
    }
    void this.syncAntigravityAccountsSnapshot().catch(() => {})
  }

  setNetworkProxySettingsResolver(resolver: () => ClaudeUsageProxySettings): void {
    this.networkProxySettingsResolver = resolver
  }

  setInactiveClaudeAccountsResolver(resolver: () => InactiveClaudeAccount[]): void {
    this.inactiveClaudeAccountsResolver = resolver
    this.inactiveClaudeAccountsGeneration += 1
  }

  setInactiveCodexAccountsResolver(resolver: () => InactiveCodexAccountInfo[]): void {
    this.inactiveCodexAccountsResolver = resolver
    this.inactiveCodexAccountsGeneration += 1
    this.pruneInactiveCodexState()
  }
  attach(mainWindow: BrowserWindow, publishToWindows?: (state: RateLimitState) => void): void {
    this.detachWindowListeners?.()
    this.mainWindow = mainWindow
    this.publishStateToWindows = publishToWindows ?? null
    const onResume = (allowVisibleBootstrap = false): void => {
      this.flushDesktopUsage()
      this.syncPollTimer()
      void this.refreshIfWatched({ allowVisibleBootstrap })
    }
    const detach = bindRateLimitWindowListeners(mainWindow, {
      onFocus: () => onResume(false),
      onVisible: () => onResume(true),
      onPause: () => this.syncPollTimer(),
      onClosed: () => {
        if (this.detachWindowListeners === detach) {
          this.detachWindowListeners = null
        }
        if (this.mainWindow === mainWindow) {
          this.mainWindow = null
          this.usagePublication.clearDesktop()
          this.syncPollTimer()
        }
      }
    })
    this.detachWindowListeners = detach
    this.syncPollTimer()
    this.scheduleDeferredStartupRefresh()
  }

  /** Counts a paired client's usage stream so polls run without a focused window; returns its release. */
  addUsageViewer(): () => void {
    const hadViewer = this.usageViewers > 0
    this.usageViewers += 1
    if (!hadViewer) {
      // Queue a follow-up cycle only if connecting this viewer actually re-enabled a provider.
      const { sharedReEnabled } = this.reconcileProviderUsageInternal({ triggerRefresh: false })
      const now = Date.now()
      const unwinding = this.isAntigravityFetching && this.antigravityInFlightAborted
      if (this.isFetching) {
        this.triggerAntigravityLaneRefresh(now)
      } else if (unwinding && this.shouldRefreshAntigravityNow(now)) {
        this.antigravityFetchQueued ??= { force: false }
      }
      if (
        sharedReEnabled &&
        this.isFetching &&
        this.getActiveWindowRefreshPlan(now).kind !== 'none'
      ) {
        this.fullFetchQueued ??= { force: false }
      }
      this.syncPollTimer()
    }
    let released = false
    return () => {
      if (!released) {
        released = true
        if (--this.usageViewers === 0) {
          this.reconcileProviderUsage()
        }
      }
    }
  }

  start(options: { fetchImmediately?: boolean } = {}): void {
    this.publicationStopped = false
    this.watchMuseWeeklyExpiry()
    this.pollScheduler.start()
    if (options.fetchImmediately !== false) {
      this.clearDeferredStartupRefresh()
      void this.fetchAll()
    } else {
      if (this.mainWindow || this.usageViewers > 0) {
        this.scheduleDeferredStartupRefresh()
      }
      // Passive terminal usage needs account attribution even without a usage viewer.
      if (this.isProviderUsageEnabled('claude') && !this.isClaudeOAuthUsageEnabled()) {
        void this.fetchClaudeOnly({ force: true })
      }
    }
    this.syncPollTimer()
  }

  stop(): void {
    this.publicationStopped = true
    this.cursorSignInRefresh.forget()
    this.usagePublication.clear()
    this.abortActiveFetchCycle()
    this.clearQueuedFetches()
    this.inactiveClaudeFetching.clear()
    this.inactiveCodexFetching.clear()
    this.resolveAndClearFetchIdleWaiters()
    this.stopTimer()
    this.clearDeferredStartupRefresh()
    this.museWeeklyExpiry.stop()
    this.detachWindowListeners?.()
    this.detachWindowListeners = null
    this.mainWindow = null
    this.readingsStore?.stop()
  }

  async getState(): Promise<RateLimitState> {
    return (await this.getStateForAccountStream()).rateLimits
  }

  async getStateForAccountStream(): Promise<AccountStreamUsage> {
    const persisted = await readPersistedCredentialFlags()
    this.pruneInactiveClaudeState()
    this.pruneInactiveCodexState()
    return {
      usageRevision: this.usagePublication.revision,
      rateLimits: {
        ...this.state,
        muse: withoutExpiredMuseWeekly(this.state.muse),
        antigravity: this.publishedAntigravity(),
        ...persisted,
        opencodeGoApiKeyConfigured: this.openCodeGoUsage.apiKeyConfigured,
        fireworksNexusConfigured: this.fireworksNexusUsage.configured,
        grokAuthConfigured: this.grokUsage.authConfigured,
        cursorAuthConfigured: this.cursorUsage.authConfigured,
        cursorStatusRevision: this.cursorUsage.statusRevision,
        copilotAuthConfigured: this.copilotAuthConfigured,
        claudeTarget: this.claudeFetchTarget,
        codexTarget: this.codexFetchTarget,
        antigravityTarget: this.antigravityFetchTarget,
        inactiveClaudeAccounts: this.buildInactiveArray(
          this.inactiveClaudeCache,
          this.inactiveClaudeFetching
        ),
        inactiveCodexAccounts: this.buildInactiveArray(
          this.inactiveCodexCache,
          this.inactiveCodexFetching
        ),
        antigravityAccounts: this.antigravityAccounts,
        inactiveAntigravityReads: this.publishedInactiveAntigravityReads()
      }
    }
  }
}
