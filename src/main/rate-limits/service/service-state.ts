import type { BrowserWindow } from 'electron'
import type { LocalAccountRuntimeTarget } from '../../../shared/agent-accounts/local-account-runtime'
import type {
  AntigravityAccountUsage,
  InactiveAccountUsage,
  ProviderRateLimits,
  RateLimitState,
  UsageReadingAccount
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { AntigravityAccountUsageRecorder } from '../providers/antigravity/antigravity-account-usage'
import type { InactiveAntigravityQueueHost } from './service-inactive-antigravity'
import {
  type ActiveRateLimitProvider,
  type InactiveCodexAccountInfo,
  type InternalRateLimitState,
  type CodexHomePathResolver,
  type KimiHomeResolver,
  type ClaudeAuthPreparationResolver,
  type OpenCodeGoRateLimitConfig,
  type MiniMaxRateLimitConfig,
  type ClaudeOAuthUsageEnabledResolver,
  type ZcodePlanRateLimitConfig,
  type DeepSeekRateLimitConfig,
  type GeminiCliOAuthEnabledResolver,
  DEFAULT_POLL_MS
} from './service-types'
import { ProviderUsageGate } from './provider-usage-gate'
import { AntigravityTargetUsageCoordinator } from './antigravity-target-usage-read'
import type { NormalizedCodexAccountSelectionTarget } from '../../../shared/agent-accounts/codex/codex-selection-lane'
import type { NormalizedClaudeAccountSelectionTarget } from '../../claude-accounts/selection/runtime-selection'
import type { InactiveClaudeAccount } from '../providers/claude/claude-managed-account-usage'
import type { NetworkProxySettings } from '../../../shared/network/network-proxy'
import type { UsageHistoryRecorder } from '../usage-history/usage-history-recorder'
import { readGrokAuthSession } from '../providers/grok/grok-auth'
import { CredentialChangeWatcher } from './credential-change-fingerprint'
import type { AntigravityQueuedFetch } from './antigravity-reading-fetch'
import { UsagePollScheduler } from './service-poll-scheduler'
import * as icf from './service-inactive-claude-fetch'
import type * as claudeFresh from './service-claude-freshness'

export abstract class RateLimitServiceState {
  protected state: InternalRateLimitState = {
    claude: null,
    codex: null,
    gemini: null,
    opencodeGo: null,
    kimi: null,
    minimax: null,
    grok: null,
    antigravity: null,
    cursor: null,
    copilot: null,
    zcode: null,
    muse: null,
    deepseek: null,
    mistralVibe: null
  }
  protected grokAuthConfigured = readGrokAuthSession().status === 'ok'
  // Async Keychain/desktop DB probing belongs in fetch cycles, never synchronous construction.
  protected cursorAuthConfigured = false
  protected copilotAuthConfigured = false
  protected openCodeGoApiKeyConfigured = false
  protected pollInterval: number = DEFAULT_POLL_MS
  protected readonly pollScheduler = new UsagePollScheduler()
  protected deferredStartupRefreshTimer: ReturnType<typeof setTimeout> | null = null
  protected readonly credentialChangeWatcher = new CredentialChangeWatcher()
  // Coalesce focus/show/restore bursts into provider-throttled retries.
  protected lastActiveFailureRetryAtByProvider: Record<ActiveRateLimitProvider, number> = {
    claude: 0,
    codex: 0,
    gemini: 0,
    'opencode-go': 0,
    kimi: 0,
    minimax: 0,
    grok: 0,
    antigravity: 0,
    cursor: 0,
    copilot: 0,
    zcode: 0,
    muse: 0,
    deepseek: 0,
    'mistral-vibe': 0
  }
  // Failures increase activation backoff; success/unavailable resets it.
  protected activeFailureStreakByProvider: Record<ActiveRateLimitProvider, number> = {
    claude: 0,
    codex: 0,
    gemini: 0,
    'opencode-go': 0,
    kimi: 0,
    minimax: 0,
    grok: 0,
    antigravity: 0,
    cursor: 0,
    copilot: 0,
    zcode: 0,
    muse: 0,
    deepseek: 0,
    'mistral-vibe': 0
  }
  protected mainWindow: BrowserWindow | null = null
  protected publishStateToWindows: ((state: RateLimitState) => void) | null = null
  /** Paired clients streaming usage (accounts.subscribe); headless hosts have no window to watch. */
  protected usageViewers = 0
  protected detachWindowListeners: (() => void) | null = null
  protected isFetching = false
  // A thrown cycle saves no reading to pace the next automatic refresh.
  protected fetchThrewAt = 0
  protected fullFetchQueued: claudeFresh.QueuedFullFetch | null = null
  protected codexOnlyFetchQueued: claudeFresh.QueuedGatedFetch = false
  protected claudeOnlyFetchQueued: claudeFresh.QueuedGatedFetch = false
  protected grokOnlyFetchQueued: claudeFresh.QueuedGatedFetch = false
  protected kimiOnlyFetchQueued: claudeFresh.QueuedGatedFetch = false
  protected cursorOnlyFetchQueued = false
  protected copilotOnlyFetchQueued = false
  protected openCodeGoOnlyFetchQueued = false
  protected zcodeOnlyFetchQueued = false
  protected deepseekOnlyFetchQueued = false
  protected isAntigravityFetching = false
  protected isAntigravityCycleRunning = false
  protected antigravityFetchQueued: AntigravityQueuedFetch | null = null
  protected antigravityFetchStartedAt = 0
  protected antigravityFetchIdleResolvers: (() => void)[] = []
  protected activeFetchAbortControllers = new Set<AbortController>()
  protected fetchIdleWaiters: { resolve: () => void; reject: (reason: unknown) => void }[] = []
  protected codexFetchGeneration = 0
  protected lastCodexFullGate: {
    at: number
    generation: number
    target: NormalizedCodexAccountSelectionTarget
    reading: ProviderRateLimits | null
  } | null = null
  protected claudeFetchGeneration = 0
  protected claudeUsageAbortController = new AbortController()
  protected liveClaudeUsage: ProviderRateLimits | null = null
  // Why: cached display receipts cannot establish when the selected account was last checked.
  protected lastClaudeCheckCompletedAt: number | null = null
  // Capture account attribution once per cycle instead of rerunning auth preparation on every post.
  protected lastClaudeAuthSnapshot: {
    configDir: string | null
    home: string | undefined
    provenance: string
    readingAccount?: UsageReadingAccount
  } | null = null
  /** Where the applied host-runtime Claude/Codex readings were taken. */
  protected usageReadingAccounts: Partial<
    Record<'claude' | 'codex', { home: string; provenance: string }>
  > = {}
  protected opencodeFetchGeneration = 0
  protected minimaxFetchGeneration = 0
  protected zcodeFetchGeneration = 0
  protected deepseekFetchGeneration = 0
  protected antigravityFetchGeneration = 0
  protected antigravitySnapshotGeneration = 0
  protected antigravityUsageAbortController = new AbortController()
  protected lastOpencodeConfigHash = ''
  protected lastMiniMaxConfigHash = ''
  protected lastZcodeConfigHash = ''
  protected lastDeepSeekConfigHash = ''
  protected codexHomePathResolver: CodexHomePathResolver | null = null
  protected codexFetchTarget: NormalizedCodexAccountSelectionTarget = {
    runtime: 'host',
    wslDistro: null
  }
  // Runtime policy may change between cycles.
  protected kimiHomeResolver: KimiHomeResolver | null = null
  protected claudeAuthPreparationResolver: ClaudeAuthPreparationResolver | null = null
  protected claudeFetchTarget: NormalizedClaudeAccountSelectionTarget = {
    runtime: 'host',
    wslDistro: null
  }
  protected openCodeGoConfigResolver: (() => OpenCodeGoRateLimitConfig) | null = null
  protected openCodeGoApiKeyResolver: (() => string | null | Promise<string | null>) | null = null
  protected miniMaxConfigResolver:
    | (() => MiniMaxRateLimitConfig | Promise<MiniMaxRateLimitConfig>)
    | null = null
  protected zcodePlanConfigResolver:
    | (() => ZcodePlanRateLimitConfig | Promise<ZcodePlanRateLimitConfig>)
    | null = null
  protected geminiCliOAuthEnabledResolver: GeminiCliOAuthEnabledResolver | null = null
  protected deepSeekConfigResolver:
    | (() => DeepSeekRateLimitConfig | Promise<DeepSeekRateLimitConfig>)
    | null = null
  protected claudeOAuthUsageEnabledResolver: ClaudeOAuthUsageEnabledResolver | null = null
  protected readonly providerUsageGate = new ProviderUsageGate()
  protected readonly antigravityTargetUsageReads = new AntigravityTargetUsageCoordinator()
  protected antigravityFetchTarget: LocalAccountRuntimeTarget = { runtime: 'host', wslDistro: null }
  protected antigravityAccountUsageRecorder: AntigravityAccountUsageRecorder | null = null
  protected antigravityAccounts: AntigravityAccountUsage[] = []
  protected inactiveClaudeAccountsResolver: (() => InactiveClaudeAccount[]) | null = null
  protected inactiveCodexAccountsResolver: (() => InactiveCodexAccountInfo[]) | null = null
  protected networkProxySettingsResolver: (() => NetworkProxySettings) | null = null
  protected usageHistory: UsageHistoryRecorder | null = null
  protected inactiveClaudeCache = new Map<string, ProviderRateLimits>()
  protected inactiveCodexCache = new Map<string, ProviderRateLimits>()
  protected claudeResetInFlight = false
  protected inactiveClaudeFetching = new Set<string>()
  protected inactiveClaudeCoord = icf.createInactiveClaudeCoord()
  protected get inactiveClaudeQueuedForce() {
    return this.inactiveClaudeCoord.queuedForce
  }
  protected set inactiveClaudeQueuedForce(q) {
    this.inactiveClaudeCoord.queuedForce = q
  }
  protected inactiveCodexFetching = new Set<string>()
  protected inactiveCodexFetchInFlight: { generation: number; done: Promise<void> } | null = null
  protected lastInactiveClaudeFetchAt = 0
  protected inactiveClaudeAccountsGeneration = 0
  protected lastInactiveCodexFetchAt = 0
  protected inactiveCodexAccountsGeneration = 0
  protected inactiveAntigravityQueue: InactiveAntigravityQueueHost['state'] = {
    inFlight: null,
    forceQueued: false,
    signInHolds: new Map(),
    lastReadAt: new Map(),
    readStatus: new Map(),
    inFlightProbes: new Map()
  }

  protected abstract getState(): Promise<RateLimitState>
  protected abstract pushToRenderer(): void

  protected buildInactiveArray(
    cache: Map<string, ProviderRateLimits>,
    fetching: Set<string>
  ): InactiveAccountUsage[] {
    const result: InactiveAccountUsage[] = []
    for (const [accountId, limits] of cache) {
      result.push({
        accountId,
        rateLimits: limits,
        updatedAt: limits.updatedAt,
        isFetching: fetching.has(accountId)
      })
    }
    // New uncached accounts still need loading indicators.
    for (const accountId of fetching) {
      if (!cache.has(accountId)) {
        result.push({
          accountId,
          rateLimits: null,
          updatedAt: 0,
          isFetching: true
        })
      }
    }
    return result
  }

  protected rememberUsageReadingAccount(
    provider: 'claude' | 'codex',
    target: { runtime: 'host' | 'wsl' },
    home: string | null | undefined,
    provenance: string | null
  ): void {
    const previous = this.usageReadingAccounts[provider]
    // The same object while unchanged: its identity is how readers see the reading's source move.
    this.usageReadingAccounts[provider] =
      target.runtime !== 'host' || !home || provenance === null
        ? undefined
        : previous?.home === home && previous.provenance === provenance
          ? previous
          : { home, provenance }
  }

  protected advanceConfigHash(
    hashKey: 'lastOpencodeConfigHash' | 'lastMiniMaxConfigHash' | 'lastZcodeConfigHash',
    genKey: 'opencodeFetchGeneration' | 'minimaxFetchGeneration' | 'zcodeFetchGeneration',
    skipped: boolean,
    nextHash: () => string
  ): boolean {
    if (skipped) {
      return false
    }
    const next = nextHash()
    if (next === this[hashKey]) {
      return false
    }
    this[hashKey] = next
    this[genKey] += 1
    return true
  }

  protected updateState(next: InternalRateLimitState): void {
    this.state = next
    this.usageHistory?.record(next)
    this.pushToRenderer()
  }

  protected pruneInactiveMap(
    ids: readonly { id: string }[] | undefined,
    cache: Map<string, ProviderRateLimits>,
    fetching: Set<string>
  ): void {
    const currentIds = new Set((ids ?? []).map((account) => account.id))
    for (const accountId of cache.keys()) {
      if (!currentIds.has(accountId)) {
        cache.delete(accountId)
      }
    }
    for (const accountId of fetching) {
      if (!currentIds.has(accountId)) {
        fetching.delete(accountId)
      }
    }
  }

  protected claudeTargetKey = (t = this.claudeFetchTarget) =>
    t.runtime === 'wsl' ? `wsl:${(t.wslDistro ?? '').toLowerCase()}` : 'host'
  protected claudeScope = () => ({ k: this.claudeTargetKey(), g: this.claudeFetchGeneration })
  protected bindClaudeOutcome = (exp: boolean, t: typeof this.claudeFetchTarget, g: number) => {
    const k = this.claudeTargetKey(t)
    const ok = () => g === this.claudeFetchGeneration && k === this.claudeTargetKey()
    return icf.bindActiveClaudeOutcome(this.inactiveClaudeCoord, exp, ok)
  }

  getAccountRefreshGenerations(): readonly [claude: number, codex: number] {
    return [this.claudeFetchGeneration, this.codexFetchGeneration]
  }
}
