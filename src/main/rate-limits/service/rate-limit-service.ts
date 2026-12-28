import type { BrowserWindow } from 'electron'
import type {
  ExternalUsageAccountLookupHint,
  ExternalUsageCommandConfig,
  ExternalUsageProvider,
  ExternalUsageSourcesSettings,
  ExternalUsageTestResult
} from '#shared/agent-usage/rate-limits/external-usage-source-types'
import type { ExternalUsageAccountMetadata, ExternalUsageRunner } from './external-usage-service'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import type {
  AntigravityAccountUsage,
  CursorAccountStatus,
  ProviderRateLimits,
  RateLimitState,
  RuntimeTargetUsageProvider
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsageReadingsSnapshot } from '../../../shared/agent-usage/rate-limits/usage-readings-types'
import type { LocalAccountRuntimeTarget } from '../../../shared/agent-accounts/local-account-runtime'
import type {
  ClaudeAccountSelectionTarget,
  NormalizedClaudeAccountSelectionTarget
} from '../../claude-accounts/selection/runtime-selection'
import type { AntigravityAccountUsageRecorder } from '../providers/antigravity/antigravity-account-usage'
import type { InactiveClaudeAccount } from '../providers/claude/claude-managed-account-usage'
import type { UsageReadingSource } from './usage-reading-source'
import type {
  CodexAccountSelectionTarget,
  NormalizedCodexAccountSelectionTarget
} from '#shared/agent-accounts/codex/codex-selection-lane'
import type { LiveUsageAccountResolver } from '../../providers/accounts/provider-live-usage-accounts'
import type { ClaudeUsageProxySettings } from '../providers/claude/claude-settings-proxy'
import { withCodexUsageRetry } from '../providers/codex/codex-usage-refresh-retry'
import type { UsageReadingsStore } from '../readings/usage-readings-store'
import { createRateLimitServiceParts } from './rate-limit-service-parts'
import { isWithinRefetchLimit } from './failure-backoff'
import type * as config from './service-types'
import type { AccountStreamUsage } from './usage-state-publisher'

type Parts = ReturnType<typeof createRateLimitServiceParts>
type Antigravity = Parts['antigravity']
type Args<T, Method extends keyof T> = T[Method] extends (...args: infer A) => unknown ? A : never

/** Reads each provider's usage limits and publishes them to the desktop and paired clients. */
export class RateLimitService {
  private networkProxySettingsResolver: (() => ClaudeUsageProxySettings) | null = null
  private readonly parts = createRateLimitServiceParts({
    networkProxySettings: () => this.networkProxySettingsResolver?.()
  })

  start(options?: { fetchImmediately?: boolean }): void {
    this.parts.lifecycle.start(options)
  }

  stop(): void {
    this.parts.lifecycle.stop()
  }

  attach(mainWindow: BrowserWindow, publishToWindows?: (state: RateLimitState) => void): void {
    this.parts.lifecycle.attach(mainWindow, publishToWindows)
  }

  refreshOnOwnerReturn(): Promise<void> {
    return this.parts.lifecycle.refreshOnOwnerReturn()
  }

  addUsageViewer(): () => void {
    return this.parts.enablement.addViewer()
  }

  async getState(): Promise<RateLimitState> {
    return (await this.getStateForAccountStream()).rateLimits
  }

  getStateForAccountStream(): Promise<AccountStreamUsage> {
    return this.parts.readState()
  }

  onStateChange(listener: (state: AccountStreamUsage) => void): () => void {
    return this.parts.publisher.onStateChange(listener)
  }

  onUsageChange(...args: Args<Parts['publisher']['deltas'], 'subscribe'>) {
    return this.parts.publisher.deltas.subscribe(...args)
  }

  onUsageRevision(listener: () => void): () => void {
    return this.parts.publisher.onUsageRevision(listener)
  }

  setAccountUsageDeltasEnabled(read: () => boolean): void {
    this.parts.publisher.deltasEnabled = read
  }

  accountUsageDeltasEnabled(): boolean {
    return this.parts.publisher.deltasEnabled()
  }

  cachedUsageRevision(): number {
    return this.parts.publisher.revision
  }

  getAccountRefreshGenerations(): readonly [claude: number, codex: number, muse: number] {
    return [this.parts.claude.generation, this.parts.codex.generation, this.parts.muse.generation]
  }

  async refresh(
    displayedAccounts?: readonly RuntimeTargetUsageProvider[],
    options?: { explicit?: boolean }
  ): Promise<RateLimitState> {
    const { gate, polling, queue } = this.parts
    const explicit = options?.explicit ?? displayedAccounts !== undefined
    const claude = displayedAccounts?.includes('claude') && !gate.isEnabled('claude')
    const codex = displayedAccounts?.includes('codex') && !gate.isEnabled('codex')
    await Promise.all([
      polling.fetchAll({ force: true, explicit }),
      claude && queue.fetchClaude({ force: true, explicit, allowDisabled: true }),
      codex && queue.fetchCodex({ force: true, allowDisabled: true })
    ])
    return this.getState()
  }

  /** Reconnecting mobile needs fresh data, but subscription replay must not force redundant fetches. */
  refreshIfStale(): Promise<RateLimitState> {
    return this.parts.polling.refreshDue()
  }

  private async refreshAndRead(fetch: Promise<void>): Promise<RateLimitState> {
    await fetch
    return this.getState()
  }

  refreshGrok = (): Promise<RateLimitState> =>
    this.refreshAndRead(this.parts.queue.fetchGrok({ force: true, allowDisabled: true }))
  refreshKimi = (): Promise<RateLimitState> =>
    this.refreshAndRead(this.parts.queue.fetchKimi({ force: true, allowDisabled: true }))
  refreshCopilot = (): Promise<RateLimitState> =>
    this.refreshAndRead(this.parts.queue.fetchForced('copilot'))
  refreshOpenCodeGo = (): Promise<RateLimitState> =>
    this.refreshAndRead(this.parts.queue.fetchForced('openCodeGo'))
  refreshZcode = (): Promise<RateLimitState> =>
    this.refreshAndRead(this.parts.queue.fetchForced('zcode'))
  refreshDeepSeek = (): Promise<RateLimitState> =>
    this.refreshAndRead(this.parts.queue.fetchForced('deepSeek'))
  refreshCursor = (options?: { desktopPrompt: boolean }): Promise<RateLimitState> =>
    this.parts.cursorSignIn.refresh(options)
  refreshAntigravity = (options?: { allowDisabled?: boolean }): Promise<RateLimitState> =>
    this.refreshAndRead(
      this.parts.antigravity.lane.fetch({
        force: true,
        allowDisabled: options?.allowDisabled ?? true
      })
    )

  setPollingInterval(ms: number): void {
    this.parts.polling.setInterval(ms)
  }

  setProviderUsagePolicyResolver(resolver: config.ProviderUsagePolicyResolver): void {
    this.parts.gate.setProviderUsagePolicyResolver(resolver)
    this.reconcileProviderUsage()
  }

  setMuseUsageEnabledResolver(resolver: config.MuseUsageEnabledResolver): void {
    this.parts.gate.setMuseUsageEnabledResolver(resolver)
  }

  reconcileProviderUsage(options: { triggerRefresh?: boolean } = {}): boolean {
    return this.parts.enablement.reconcile({ ...options, queueKimiWhileFetching: false }).reEnabled
  }

  setClaudeOAuthUsageEnabledResolver(resolver: config.ClaudeOAuthUsageEnabledResolver): void {
    this.parts.claude.oauthEnabledResolver = resolver
  }

  setExternalUsageConfigResolver(resolver: () => ExternalUsageSourcesSettings | undefined): void {
    this.parts.externalUsage.setConfigResolver(resolver)
  }

  setExternalAccountMetadataResolver(
    resolver: (
      provider: ExternalUsageProvider,
      accountId: string | null
    ) => ExternalUsageAccountMetadata
  ): void {
    this.parts.externalUsage.setMetadataResolver(resolver)
  }

  setExternalUsageRunnerForTests(runner: Partial<ExternalUsageRunner> | null): void {
    this.parts.externalUsage.setRunnerForTests(runner)
  }

  testExternalUsageSource(
    provider: ExternalUsageProvider,
    commandConfig: ExternalUsageCommandConfig,
    hint?: ExternalUsageAccountLookupHint
  ): Promise<ExternalUsageTestResult> {
    return this.parts.externalUsage.testCommand(provider, commandConfig, hint)
  }

  onExternalUsageConfigChanged(): void {
    this.parts.claude.abortReads()
    this.parts.inactiveClaude.discardRunningReads()
    this.parts.inactiveCodex.discardRunningReads()
    void this.parts.polling.fetchAll({ force: true })
    if (this.parts.externalUsage.hasAnyExternal('claude')) {
      void this.parts.inactiveClaude.fetch(false, true)
    }
    if (this.parts.externalUsage.hasAnyExternal('codex')) {
      void this.parts.inactiveCodex.fetch(true)
    }
    if (this.parts.externalUsage.hasAnyExternal('antigravity')) {
      void this.parts.antigravity.inactive.fetch(true)
    }
  }

  discardClaudeOAuthUsage(): void {
    this.parts.selectedAccounts.discardClaudeOAuthUsage()
  }

  setClaudeAuthPreparationResolver(resolver: config.ClaudeAuthPreparationResolver): void {
    this.parts.claude.authResolver = resolver
  }

  setClaudeFetchTarget(target?: ClaudeAccountSelectionTarget): void {
    this.parts.selectedAccounts.setClaudeTarget(target)
  }

  refreshForClaudeAccountChange(...args: Args<Parts['selectedAccounts'], 'changeClaudeAccount'>) {
    return this.parts.selectedAccounts.changeClaudeAccount(...args)
  }

  refreshClaudeForTarget(...args: Args<Parts['selectedAccounts'], 'refreshClaudeForTarget'>) {
    return this.parts.selectedAccounts.refreshClaudeForTarget(...args)
  }

  setCodexHomePathResolver(resolver: config.CodexHomePathResolver): void {
    this.parts.codex.homePathResolver = resolver
  }

  setCodexFetchTarget(target?: CodexAccountSelectionTarget): void {
    this.parts.selectedAccounts.setCodexTarget(target)
  }

  refreshForCodexAccountChange(...args: Args<Parts['selectedAccounts'], 'changeCodexAccount'>) {
    return this.parts.selectedAccounts.changeCodexAccount(...args)
  }

  refreshForMuseAccountChange(...args: Args<Parts['selectedAccounts'], 'changeMuseAccount'>) {
    return this.parts.selectedAccounts.changeMuseAccount(...args)
  }

  syncMuseAccountSelection(
    activeAccountId: string | null,
    options?: { skipFetch?: boolean }
  ): void {
    this.parts.selectedAccounts.syncMuseAccountSelection(activeAccountId, options)
  }

  refreshCodexForTarget(...args: Args<Parts['selectedAccounts'], 'refreshCodexForTarget'>) {
    return this.parts.selectedAccounts.refreshCodexForTarget(...args)
  }

  /** A person's Codex refresh: a held Codex login it checks may send once more. */
  refreshCodexForUser = (target?: CodexAccountSelectionTarget): Promise<RateLimitState> =>
    withCodexUsageRetry(() => this.refreshCodexForTarget(target, true))

  consumeCodexRateLimitResetCredit(...args: Args<Parts['codexReset'], 'consume'>) {
    return this.parts.codexReset.consume(...args)
  }

  usageReading(provider: 'claude' | 'codex'): ProviderRateLimits | null {
    return this.parts.accountRequests.reading(provider)
  }

  usageReadingAccount(provider: 'claude' | 'codex'): UsageReadingSource | null {
    return this.parts.accountRequests.readingSource(provider)
  }

  cachedAccountUsage(provider: 'claude' | 'codex', forSwitch = false) {
    return this.parts.accountRequests.cached(provider, forSwitch)
  }

  requestUsageReading(...args: Args<Parts['accountRequests'], 'request'>) {
    return this.parts.accountRequests.request(...args)
  }

  setLiveUsageAccountResolver(resolver: LiveUsageAccountResolver): void {
    this.parts.liveClaude.resolveAccount = resolver
  }

  ingestLiveClaudeRateLimits(event: ClaudeStatusLineRateLimits): void {
    this.parts.liveClaude.ingest(event)
  }

  bindClaudeRateLimits(...args: Args<Parts['liveClaude'], 'bind'>) {
    return this.parts.liveClaude.bind(...args)
  }

  setInactiveClaudeAccountsResolver(
    resolver: (shown: NormalizedClaudeAccountSelectionTarget) => InactiveClaudeAccount[]
  ): void {
    this.parts.inactiveClaude.setAccountsResolver(() => resolver(this.parts.claude.target))
  }

  fetchInactiveClaudeAccountsOnOpen(nativeChatPreview = false, force = false): Promise<void> {
    return this.parts.inactiveClaude.fetch(nativeChatPreview, force)
  }

  evictInactiveClaudeCache(accountId: string): void {
    this.parts.inactiveClaude.evict(accountId)
  }

  setInactiveCodexAccountsResolver(
    resolver: (shown: NormalizedCodexAccountSelectionTarget) => config.InactiveCodexAccountInfo[]
  ): void {
    this.parts.inactiveCodex.setAccountsResolver(() => resolver(this.parts.codex.target))
  }

  private readonly switchReadAt = { claude: 0, codex: 0 }

  readOtherAccounts(provider: 'claude' | 'codex', only: ReadonlySet<string>) {
    if (isWithinRefetchLimit(this.switchReadAt[provider])) {
      return undefined
    }
    this.switchReadAt[provider] = Date.now()
    const pass =
      provider === 'claude'
        ? this.parts.inactiveClaude.fetch(false, false, only)
        : this.parts.inactiveCodex.fetch(false, only)
    // The last account can be read much later than the first, even on a cancelled pass.
    return pass.finally(() => {
      this.switchReadAt[provider] = Date.now()
    })
  }

  fetchInactiveCodexAccountsOnOpen(force = false): Promise<void> {
    return this.parts.inactiveCodex.fetch(force)
  }

  evictInactiveCodexCache(accountId: string): void {
    this.parts.inactiveCodex.evict(accountId)
  }

  setAntigravityAccountUsageRecorder(recorder: AntigravityAccountUsageRecorder | null): void {
    this.parts.antigravity.accounts.setRecorder(recorder)
  }

  setAntigravityFetchTarget(target: LocalAccountRuntimeTarget): void {
    this.parts.antigravity.accounts.setTarget(target)
  }

  cachedAntigravityAccounts(): AntigravityAccountUsage[] {
    return this.parts.antigravity.accounts.list
  }

  syncAntigravityAccountsSnapshot(...args: Args<Antigravity['accounts'], 'sync'>) {
    return this.parts.antigravity.accounts.sync(...args)
  }

  updateAntigravityAccountDisplayName(...args: Args<Antigravity['accounts'], 'updateDisplayName'>) {
    this.parts.antigravity.accounts.updateDisplayName(...args)
  }

  refreshForAntigravityAccountChange(...args: Args<Antigravity['accounts'], 'refreshForChange'>) {
    return this.parts.antigravity.accounts.refreshForChange(...args)
  }

  fetchInactiveAntigravityAccountsOnOpen(force = false): Promise<void> {
    return this.parts.antigravity.inactive.fetch(force)
  }

  followAntigravityChatBilling(...args: Args<Antigravity['billing'], 'follow'>) {
    this.parts.antigravity.billing.follow(...args)
  }

  readAntigravityUsageForTarget(...args: Args<Antigravity['targetUsage'], 'read'>) {
    return this.parts.antigravity.targetUsage.read(...args)
  }

  readUsageForRuntimeTarget(...args: Args<Parts['runtimeTargetUsage'], 'read'>) {
    return this.parts.runtimeTargetUsage.read(...args)
  }

  setKimiHomeResolver(resolver: config.KimiHomeResolver): void {
    this.parts.siblings.kimi.homeResolver = resolver
    this.parts.credentialWatcher.clear('kimi')
  }

  setOpenCodeGoConfigResolver(
    resolver: config.OpenCodeGoConfigResolver,
    apiKeyResolver?: config.OpenCodeGoApiKeyResolver
  ): void {
    this.parts.siblings.openCodeGo.configResolver = resolver
    this.parts.siblings.openCodeGo.apiKeyResolver = apiKeyResolver ?? null
  }

  invalidateOpenCodeGoCredentialState(options?: { apiKeyCleared?: boolean }): void {
    this.parts.siblings.openCodeGo.invalidateCredentialState(options)
  }

  setMiniMaxConfigResolver(resolver: config.MiniMaxConfigResolver): void {
    this.parts.siblings.miniMax.configResolver = resolver
  }

  invalidateMiniMaxCredentialState(): void {
    this.parts.siblings.miniMax.invalidateCredentialState()
  }

  setZcodePlanConfigResolver(resolver: config.ZcodePlanConfigResolver): void {
    this.parts.siblings.zcode.configResolver = resolver
  }

  invalidateZcodeCredentialState(): void {
    this.parts.siblings.zcode.invalidateCredentialState()
  }

  setDeepSeekConfigResolver(resolver: config.DeepSeekConfigResolver): void {
    this.parts.siblings.deepSeek.configResolver = resolver
  }

  invalidateDeepSeekCredentialState(): void {
    this.parts.siblings.deepSeek.invalidateCredentialState()
  }

  setGeminiCliOAuthEnabledResolver(resolver: config.GeminiCliOAuthEnabledResolver): void {
    this.parts.preparation.geminiCliOAuthEnabledResolver = resolver
  }

  getCursorAccountStatus(): Promise<CursorAccountStatus | null> {
    return this.parts.siblings.cursor.getAccountStatus()
  }

  setNetworkProxySettingsResolver(resolver: () => ClaudeUsageProxySettings): void {
    this.networkProxySettingsResolver = resolver
  }

  setReadingsStore(store: UsageReadingsStore | null): void {
    this.parts.history.store = store
  }

  getUsageReadings(hostId?: string): Promise<UsageReadingsSnapshot> {
    return this.parts.history.getSnapshot(hostId)
  }

  deleteAccountReadings(
    provider: ProviderRateLimits['provider'],
    accountId: string,
    hostId?: string
  ): void {
    if (provider === 'antigravity') {
      this.parts.antigravity.accounts.snapshotGeneration += 1
    }
    this.parts.history.deleteAccount(provider, accountId, hostId)
  }
}
