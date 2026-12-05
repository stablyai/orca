import type { BrowserWindow } from 'electron'
import {
  seedLastGoodState,
  type UsageLastGoodStore
} from '../usage-last-good/usage-last-good-store'
import { hasMiniMaxSessionCookie } from '../../minimax/minimax-cookie-store'
import { hasMiniMaxApiKey } from '../../minimax/minimax-api-key-store'
import { hasZcodePlanApiKey } from '../../zcode/zcode-plan-api-key-store'
import { hasDeepSeekApiKey } from '../../deepseek/deepseek-api-key-store'
import { RateLimitServiceTargetUsageRead } from './service-target-usage-read'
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
  type InactiveCodexAccountInfo,
  type InternalRateLimitState
} from './service-types'
import { providerDisabledUsageSnapshot, antigravityStopReading } from './disabled-usage-snapshot'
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
import type { NetworkProxySettings } from '../../../shared/network/network-proxy'
import type { UsageHistoryRecorder } from '../usage-history/usage-history-recorder'
import type { AccountStreamUsage } from './service-publication'

export class RateLimitService extends RateLimitServiceTargetUsageRead {
  private lastOwnerReturnAt = Number.NEGATIVE_INFINITY
  private usageLastGood: UsageLastGoodStore | null = null
  /** Slots cleared before the last-good file loads must not be filled from that file. */
  private readonly lastGoodBlocked = new Set<keyof InternalRateLimitState>()

  /** Shows each provider's persisted last windows until a poll replaces them. Loads well inside
   *  the deferred startup poll; a provider already read by then keeps its own reading. */
  setUsageLastGoodStore(store: UsageLastGoodStore): Promise<void> {
    this.usageLastGood = store
    return store.loaded.then((restored) => {
      this.updateState(seedLastGoodState(this.state, restored, this.lastGoodBlocked))
    })
  }

  protected override updateState(next: InternalRateLimitState): void {
    super.updateState(next)
    this.usageLastGood?.record(next)
  }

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
    this.codexFetchTarget = normalizeCodexAccountSelectionTarget(target)
  }

  setKimiHomeResolver(resolver: KimiHomeResolver): void {
    this.kimiHomeResolver = resolver
  }

  setClaudeAuthPreparationResolver(resolver: ClaudeAuthPreparationResolver): void {
    this.claudeAuthPreparationResolver = resolver
  }

  setClaudeFetchTarget(target?: ClaudeAccountSelectionTarget): void {
    this.claudeFetchTarget = normalizeClaudeAccountSelectionTarget(target)
  }

  setOpenCodeGoConfigResolver(
    resolver: () => OpenCodeGoRateLimitConfig,
    apiKeyResolver?: () => string | null | Promise<string | null>
  ): void {
    this.openCodeGoConfigResolver = resolver
    this.openCodeGoApiKeyResolver = apiKeyResolver ?? null
  }

  setMiniMaxConfigResolver(
    resolver: () => MiniMaxRateLimitConfig | Promise<MiniMaxRateLimitConfig>
  ): void {
    this.miniMaxConfigResolver = resolver
  }

  setZcodePlanConfigResolver(
    resolver: () => ZcodePlanRateLimitConfig | Promise<ZcodePlanRateLimitConfig>
  ): void {
    this.zcodePlanConfigResolver = resolver
  }

  setGeminiCliOAuthEnabledResolver(resolver: GeminiCliOAuthEnabledResolver): void {
    this.geminiCliOAuthEnabledResolver = resolver
  }

  setDeepSeekConfigResolver(
    resolver: () => DeepSeekRateLimitConfig | Promise<DeepSeekRateLimitConfig>
  ): void {
    this.deepSeekConfigResolver = resolver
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
    if (changed) {
      this.stopAntigravityReading(false)
    }
  }

  discardAntigravityUsage(): void {
    this.stopAntigravityReading(true)
  }

  // discard forces a null reading; a target change keeps a disabled snapshot when usage is off.
  private stopAntigravityReading(discard: boolean): void {
    void (this.lastGoodBlocked.add('antigravity'), this.abortAntigravityUsageFetch())
    void ((this.antigravityFetchGeneration += 1), (this.antigravitySnapshotGeneration += 1))
    void ((this.antigravityAccounts = []), (this.activeFailureStreakByProvider.antigravity = 0))
    this.providerUsageGate.clearSuspendedReading('antigravity')
    const next = antigravityStopReading(discard, this.isProviderUsageEnabled('antigravity'))
    if (this.state.antigravity !== next) {
      this.updateState({ ...this.state, antigravity: next })
    }
    void this.syncAntigravityAccountsSnapshot().catch(() => {})
  }

  setNetworkProxySettingsResolver(resolver: () => NetworkProxySettings): void {
    this.networkProxySettingsResolver = resolver
  }

  setUsageHistoryRecorder(recorder: UsageHistoryRecorder): void {
    void ((this.usageHistory = recorder), recorder.record(this.state))
    // A client that read state before the saved history loaded gets it without waiting for a poll.
    void recorder.loaded.then(() => this.usageHistory === recorder && this.pushToRenderer())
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
  attach(mainWindow: BrowserWindow): void {
    this.detachWindowListeners?.()
    this.mainWindow = mainWindow
    const refreshOnResume = (): void => {
      this.flushDesktopUsage()
      void this.refreshIfWatched()
    }
    // Replacing windows must also detach the old closed listener.
    const detachWindowListeners = (): void => {
      mainWindow.removeListener('focus', refreshOnResume)
      mainWindow.removeListener('show', refreshOnResume)
      mainWindow.removeListener('restore', refreshOnResume)
      mainWindow.removeListener('closed', onClosed)
    }
    const onClosed = (): void => {
      detachWindowListeners()
      if (this.detachWindowListeners === detachWindowListeners) {
        this.detachWindowListeners = null
      }
      if (this.mainWindow === mainWindow) {
        this.mainWindow = null
        this.usagePublication.clearDesktop()
      }
    }
    mainWindow.on('focus', refreshOnResume)
    mainWindow.on('show', refreshOnResume)
    mainWindow.on('restore', refreshOnResume)
    mainWindow.on('closed', onClosed)
    this.detachWindowListeners = detachWindowListeners
    // Quota probes spawn CLIs/use network; defer past first paint, then show/focus refresh.
    this.scheduleDeferredStartupRefresh()
  }

  /** Counts a paired client's usage stream so polls run without a focused window; returns its release. */
  addUsageViewer(): () => void {
    const hadViewer = this.usageViewers > 0
    this.usageViewers += 1
    if (!hadViewer) {
      // Queue a follow-up cycle only if connecting this viewer actually re-enabled a provider.
      const { sharedReEnabled } = this.reconcileProviderUsageInternal({
        triggerRefresh: false
      })
      const now = Date.now()
      const unwindingAbortedAntigravity =
        this.isAntigravityFetching && this.antigravityInFlightAborted
      if (this.isFetching) {
        this.triggerAntigravityLaneRefresh(now)
      } else if (unwindingAbortedAntigravity && this.shouldRefreshAntigravityNow(now)) {
        this.antigravityFetchQueued ??= { force: false }
      }
      if (
        sharedReEnabled &&
        this.isFetching &&
        this.getActiveWindowRefreshPlan(now).kind !== 'none'
      ) {
        this.fullFetchQueued ??= { force: false }
      }
    }
    let released = false
    return () => {
      if (!released) {
        released = true
        this.usageViewers -= 1
        if (this.usageViewers === 0) {
          this.reconcileProviderUsage()
        }
      }
    }
  }

  start(options: { fetchImmediately?: boolean } = {}): void {
    this.publicationStopped = false
    if (options.fetchImmediately !== false) {
      this.clearDeferredStartupRefresh()
      void this.fetchAll()
    } else {
      this.scheduleDeferredStartupRefresh()
      // Passive terminal usage needs account attribution even without a usage viewer.
      if (this.isProviderUsageEnabled('claude') && !this.isClaudeOAuthUsageEnabled()) {
        void this.fetchClaudeOnly({ force: true })
      }
    }
    this.startTimer()
  }

  stop(): void {
    this.publicationStopped = true
    this.usagePublication.clear()
    this.abortActiveFetchCycle()
    this.clearQueuedFetches()
    this.inactiveClaudeFetching.clear()
    this.inactiveCodexFetching.clear()
    this.resolveAndClearFetchIdleWaiters()
    this.stopTimer()
    this.clearDeferredStartupRefresh()
    this.detachWindowListeners?.()
    this.detachWindowListeners = null
    this.mainWindow = null
    void this.usageHistory?.flush()
  }

  async getState(): Promise<RateLimitState> {
    return (await this.getStateForAccountStream()).rateLimits
  }

  async getStateForAccountStream(): Promise<AccountStreamUsage> {
    const [
      minimaxCookieConfigured,
      minimaxApiKeyConfigured,
      zcodePlanApiKeyConfigured,
      deepseekApiKeyConfigured
    ] = await Promise.all([
      hasMiniMaxSessionCookie(),
      hasMiniMaxApiKey(),
      hasZcodePlanApiKey(),
      hasDeepSeekApiKey()
    ])
    this.pruneInactiveClaudeState()
    this.pruneInactiveCodexState()
    return {
      usageRevision: this.usagePublication.revision,
      rateLimits: {
        ...this.state,
        // Filesystem-stored cookie presence keeps MiniMax visible across renderer reloads.
        minimaxCookieConfigured,
        minimaxApiKeyConfigured,
        zcodePlanApiKeyConfigured,
        deepseekApiKeyConfigured,
        opencodeGoApiKeyConfigured: this.openCodeGoApiKeyConfigured,
        grokAuthConfigured: this.grokAuthConfigured,
        cursorAuthConfigured: this.cursorAuthConfigured,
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
        usageHistory: this.usageHistory?.snapshot()
      }
    }
  }
}
