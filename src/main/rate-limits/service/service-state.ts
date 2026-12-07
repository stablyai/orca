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
import type { ClaudeRejectedToken } from '../providers/claude/claude-usage-fetch-options'
import type { NetworkProxySettings } from '../../../shared/network/network-proxy'
import { readGrokAuthSession } from '../providers/grok/grok-auth'
import {
  createEmptyUsageReadingsSnapshot,
  LOCAL_USAGE_READINGS_HOST_ID,
  type UsageReadingsSnapshot
} from '../../../shared/agent-usage/rate-limits/usage-readings-types'
import type { UsageReadingsStore } from '../readings/usage-readings-store'

const INTERNAL_STATE_PROVIDER_KEYS: readonly (keyof InternalRateLimitState)[] = [
  'claude',
  'codex',
  'gemini',
  'opencodeGo',
  'kimi',
  'minimax',
  'grok',
  'antigravity',
  'cursor',
  'copilot',
  'zcode',
  'muse',
  'deepseek'
]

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
    deepseek: null
  }
  protected grokAuthConfigured = readGrokAuthSession().status === 'ok'
  // Async Keychain/desktop DB probing belongs in fetch cycles, never synchronous construction.
  protected cursorAuthConfigured = false
  protected copilotAuthConfigured = false
  protected openCodeGoApiKeyConfigured = false
  protected pollInterval: number = DEFAULT_POLL_MS
  protected timer: ReturnType<typeof setInterval> | null = null
  protected deferredStartupRefreshTimer: ReturnType<typeof setTimeout> | null = null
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
    deepseek: 0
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
    deepseek: 0
  }
  protected mainWindow: BrowserWindow | null = null
  /** Paired clients streaming usage (accounts.subscribe); headless hosts have no window to watch. */
  protected usageViewers = 0
  protected detachWindowListeners: (() => void) | null = null
  protected isFetching = false
  protected fullFetchQueued: { force: boolean } | null = null
  protected codexOnlyFetchQueued: false | 'gated' | 'allow-disabled' = false
  protected claudeOnlyFetchQueued: false | 'gated' | 'allow-disabled' = false
  protected grokOnlyFetchQueued = false
  protected cursorOnlyFetchQueued = false
  protected copilotOnlyFetchQueued = false
  protected openCodeGoOnlyFetchQueued = false
  protected zcodeOnlyFetchQueued = false
  protected deepseekOnlyFetchQueued = false
  protected isAntigravityFetching = false
  protected antigravityFetchQueued: { force: boolean; allowDisabled?: boolean } | null = null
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
  protected inactiveClaudeCache = new Map<string, ProviderRateLimits>()
  protected inactiveCodexCache = new Map<string, ProviderRateLimits>()
  protected inactiveClaudeFetching = new Set<string>()
  protected inactiveClaudeFetchInFlight = false
  protected inactiveClaudeRejectedTokens = new Map<string, ClaudeRejectedToken>()
  protected inactiveCodexFetching = new Set<string>()
  protected inactiveCodexFetchInFlight = false
  protected lastInactiveClaudeFetchAt = 0
  protected inactiveClaudeAccountsGeneration = 0
  protected lastInactiveCodexFetchAt = 0
  protected inactiveCodexAccountsGeneration = 0
  protected readingsStore: UsageReadingsStore | null = null
  constructor() {}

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

  setReadingsStore(store: UsageReadingsStore | null): void {
    this.readingsStore = store
  }

  getUsageReadings(hostId?: string): Promise<UsageReadingsSnapshot> {
    return this.readingsStore
      ? this.readingsStore.getSnapshot(hostId)
      : Promise.resolve(createEmptyUsageReadingsSnapshot())
  }

  deleteAccountReadings(
    provider: ProviderRateLimits['provider'],
    accountId: string,
    hostId = LOCAL_USAGE_READINGS_HOST_ID
  ): void {
    if (provider === 'antigravity') {
      this.antigravitySnapshotGeneration += 1
    }
    this.readingsStore?.deleteAccount(hostId, provider, accountId)
  }

  protected recordAntigravityReadings(accounts: readonly AntigravityAccountUsage[]): void {
    this.readingsStore?.recordAntigravityAccounts(LOCAL_USAGE_READINGS_HOST_ID, accounts)
  }

  protected recordUsageReading(
    limits: ProviderRateLimits | null | undefined,
    explicitAccountKey?: string | null
  ): void {
    this.readingsStore?.recordProviderLimits(
      LOCAL_USAGE_READINGS_HOST_ID,
      limits,
      explicitAccountKey
    )
  }

  protected updateState(next: InternalRateLimitState): void {
    const previous = this.state
    this.state = next
    if (this.readingsStore) {
      for (const key of INTERNAL_STATE_PROVIDER_KEYS) {
        if (next[key] !== previous[key]) {
          this.recordUsageReading(next[key])
        }
      }
    }
    this.pushToRenderer()
  }

  getAccountRefreshGenerations(): readonly [claude: number, codex: number] {
    return [this.claudeFetchGeneration, this.codexFetchGeneration]
  }
}
