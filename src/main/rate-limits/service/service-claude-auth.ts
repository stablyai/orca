import { localAccountRuntimeTargetKey } from '../../../shared/agent-accounts/local-account-runtime'
import { toWslExecutionSpace } from '../../../shared/file-access/wsl-paths'
import {
  claudeSelectionKey,
  currentClaudeTarget,
  PendingClaudeDefault,
  PendingClaudeReceipts,
  matchesClaudeTarget,
  sameClaudeTarget,
  type ClaudeUsageTarget
} from './claude-usage-target'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { RateLimitServiceLiveUsage, matchesClaudeUsageAccount } from './service-live-usage'
import { hasUsageWindows } from './service-result-policy'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import type { InactiveClaudeAccount } from '../providers/claude/claude-managed-account-usage'
import {
  normalizeClaudeAccountSelectionTarget,
  type ClaudeAccountSelectionTarget,
  type NormalizedClaudeAccountSelectionTarget
} from '../../claude-accounts/selection/runtime-selection'
import {
  claudeOAuthUsageDisabledResult,
  claudeUsageUnavailable
} from '../providers/claude/claude-usage-result'
import { readUserClaudeConfigDir } from '../../claude-accounts/profiles/claude-profile-paths'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import { claudeStatusLineTarget } from '../../agent-hooks/observations/claude-statusline-target'
import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  type ClaudeAuthPreparationResolver,
  type ClaudeOAuthUsageEnabledResolver,
  isSystemDefaultClaudeAuth,
  normalizeClaudeConfigDir
} from './service-types'

export abstract class RateLimitServiceClaudeAuth extends RateLimitServiceLiveUsage {
  private pendingClaudeReceipts?: PendingClaudeReceipts
  protected checkingClaudeDefault?: PendingClaudeDefault

  claudeSelectionKey = claudeSelectionKey

  protected clearPendingClaudeReceipts(): void {
    this.pendingClaudeReceipts = undefined
    this.checkingClaudeDefault = undefined
  }

  protected selectedClaudeAccountId?: (target: RateLimitRuntimeTarget) => string | null
  protected resolvedClaudeTarget: ClaudeUsageTarget = this.claudeFetchTarget

  setClaudeAuthPreparationResolver(
    resolver: ClaudeAuthPreparationResolver,
    selected?: (target: RateLimitRuntimeTarget) => string | null
  ): void {
    this.claudeAuthPreparationResolver = resolver
    this.selectedClaudeAccountId = selected
  }

  protected selectClaudeTarget(target?: ClaudeAccountSelectionTarget) {
    const previous = this.resolvedClaudeTarget
    this.claudeFetchTarget = normalizeClaudeAccountSelectionTarget(target)
    if (this.claudeFetchTarget.runtime !== 'wsl' || this.claudeFetchTarget.wslDistro) {
      this.checkingClaudeDefault = undefined
    }
    this.claudeFetchGeneration += 1
    const next = currentClaudeTarget(this.claudeFetchTarget, this.selectedClaudeAccountId)
    this.resolvedClaudeTarget = next
    const sameRuntime =
      localAccountRuntimeTargetKey(previous) === localAccountRuntimeTargetKey(next)
    const sameAccount = sameRuntime && previous.accountId === next.accountId
    const queued = this.claudeOnlyFetchQueued
    if (!sameAccount || (queued && queued.defaultRetry)) {
      this.claudeOnlyFetchQueued = false
    }
    return { sameRuntime, sameAccount }
  }

  setClaudeFetchTarget(target?: ClaudeAccountSelectionTarget): void {
    this.reconcileClaudeTarget()
    if (!this.selectClaudeTarget(target).sameAccount) {
      this.clearAccountObservationState('claude')
      this.providerUsageGate.clearSuspendedReading('claude')
      if (this.state.claude && this.state.claude !== providerDisabledUsageSnapshot('claude')) {
        this.updateState({ ...this.state, claude: null })
      }
    }
  }

  setClaudeOAuthUsageEnabledResolver(resolver: ClaudeOAuthUsageEnabledResolver): void {
    this.claudeOAuthUsageEnabledResolver = resolver
  }

  setInactiveClaudeAccountsResolver(resolver: () => InactiveClaudeAccount[]): void {
    this.inactiveClaudeAccountsResolver = resolver
    this.inactiveClaudeAccountsGeneration += 1
  }

  protected isClaudeOAuthUsageEnabled(): boolean {
    return this.claudeOAuthUsageEnabledResolver?.() ?? true
  }

  protected claudeReadingForTarget(reading: ProviderRateLimits | null): ProviderRateLimits | null {
    const source =
      reading?.usageMetadata?.readingAccount ?? reading?.usageMetadata?.attemptedAccount
    if (!source && reading && !hasUsageWindows(reading)) {
      return reading
    }
    return matchesClaudeTarget(this.resolvedClaudeTarget, source) ? reading : null
  }

  protected reconcileClaudeTarget(): ClaudeUsageTarget {
    const previous = this.resolvedClaudeTarget
    if (this.claudeFetchTarget.runtime !== 'wsl') {
      return previous
    }
    const target = currentClaudeTarget(this.claudeFetchTarget, this.selectedClaudeAccountId)
    if (!previous.wslDistro) {
      this.resolvedClaudeTarget = target
      const pending = this.checkingClaudeDefault
      if (pending?.matchesDiscoveredTarget(target)) {
        this.replayClaudeDefault(pending, target)
      }
      return target
    }
    if (sameClaudeTarget(previous, target)) {
      return previous
    }
    this.resolvedClaudeTarget = target
    this.claudeFetchGeneration += 1
    this.claudeOnlyFetchQueued = false
    this.lastClaudeCheckCompletedAt = null
    this.activeFailureStreakByProvider.claude = 0
    this.lastActiveFailureRetryAtByProvider.claude = 0
    this.clearAccountObservationState('claude')
    this.providerUsageGate.clearSuspendedReading('claude')
    if (this.state.claude === providerDisabledUsageSnapshot('claude')) {
      this.pushToRenderer()
    } else {
      this.updateState({
        ...this.state,
        claude: this.isClaudeOAuthUsageEnabled()
          ? claudeUsageUnavailable()
          : claudeOAuthUsageDisabledResult()
      })
    }
    return target
  }

  protected claudeFetchOptions(
    authPreparation: ClaudeRuntimeAuthPreparation | undefined,
    signal: AbortSignal
  ) {
    return {
      authPreparation,
      allowPtyFallback: process.platform !== 'win32' && !isSystemDefaultClaudeAuth(authPreparation),
      allowUsagePanelSupplement: this.shouldAllowClaudeUsagePanelSupplement(),
      networkProxySettings: this.networkProxySettingsResolver?.(),
      signal
    }
  }

  protected shouldAllowClaudeUsagePanelSupplement(): boolean {
    return process.platform !== 'win32'
  }

  protected clearAccountObservationState(provider: 'claude' | 'codex'): void {
    this.usageReadingAccounts[provider] = undefined
    this.credentialChangeWatcher.clear(provider)
    if (provider === 'claude') {
      this.pendingClaudeReceipts = undefined
      this.lastClaudeAuthSnapshot = null
      this.liveClaudeUsage = null
    }
  }

  ingestLiveClaudeRateLimits(
    event: ClaudeStatusLineRateLimits,
    source = claudeStatusLineTarget(event.paneKey)
  ): void {
    if (this.publicationStopped || !source || !this.isProviderUsageEnabled('claude')) {
      return
    }
    const target = this.reconcileClaudeTarget()
    const selection = this.claudeFetchTarget
    if (!matchesClaudeTarget(target, source)) {
      if (
        process.platform === 'win32' &&
        selection.runtime === 'wsl' &&
        !selection.wslDistro &&
        matchesClaudeTarget(selection, source, true)
      ) {
        const pending = (this.checkingClaudeDefault ??= new PendingClaudeDefault())
        pending.add(event, { ...source, accountId: this.selectedClaudeAccountId?.(source) })
        void this.checkClaudeDefault(pending)
      }
      return
    }
    const snapshot = this.lastClaudeAuthSnapshot
    if (snapshot && matchesClaudeTarget(target, snapshot.readingAccount)) {
      this.acceptLiveClaudeRateLimits(event)
      return
    }
    if (!this.claudeAuthPreparationResolver) {
      return
    }
    const pending = (this.pendingClaudeReceipts ??= new PendingClaudeReceipts())
    pending.add(event, { ...source, accountId: target.accountId })
    void this.resolvePendingClaudeReceipts(pending)
  }

  // The first report from a different distro may be the only hint of --set-default.
  protected async checkClaudeDefault(pending: PendingClaudeDefault): Promise<void> {
    const current = () =>
      this.checkingClaudeDefault === pending && this.isProviderUsageEnabled('claude')
    if (pending.checking || !current()) {
      return
    }
    pending.checking = true
    try {
      if ((await pending.confirm(current)) && current()) {
        this.replayClaudeDefault(pending, this.reconcileClaudeTarget())
      }
    } finally {
      pending.checking = false
    }
  }

  protected replayClaudeDefault(pending: PendingClaudeDefault, target: ClaudeUsageTarget): void {
    if (this.checkingClaudeDefault !== pending || !target.wslDistro) {
      return
    }
    this.checkingClaudeDefault = undefined
    for (const { event, source } of pending.receipts) {
      if (sameClaudeTarget(target, source)) {
        this.ingestLiveClaudeRateLimits(event, source)
      }
    }
  }

  private async resolvePendingClaudeReceipts(pending: PendingClaudeReceipts): Promise<void> {
    const resolve = this.claudeAuthPreparationResolver
    if (!resolve || pending.checking) {
      return
    }
    pending.checking = true
    try {
      const auth = await resolve(this.claudeFetchTarget)
      if (this.pendingClaudeReceipts !== pending || !this.isProviderUsageEnabled('claude')) {
        return
      }
      this.reconcileClaudeTarget()
      if (this.pendingClaudeReceipts === pending && this.isProviderUsageEnabled('claude')) {
        this.applyClaudeAuthSnapshot(auth)
      }
    } catch (error) {
      console.warn('[rate-limits] Failed to prepare Claude status-line attribution:', error)
    } finally {
      // A failed lookup leaves the receipts for a refresh or the next post.
      pending.checking = false
    }
  }

  protected rememberClaudeAuthSnapshot(
    authPreparation: ClaudeRuntimeAuthPreparation | undefined,
    claudeGeneration: number,
    claudeTarget: NormalizedClaudeAccountSelectionTarget
  ): void {
    this.reconcileClaudeTarget()
    // A switch during resolver await invalidates attribution; never restore the outgoing configDir.
    if (
      claudeGeneration !== this.claudeFetchGeneration ||
      !sameClaudeTarget(claudeTarget, this.claudeFetchTarget)
    ) {
      return
    }
    this.applyClaudeAuthSnapshot(authPreparation)
  }

  private applyClaudeAuthSnapshot(authPreparation: ClaudeRuntimeAuthPreparation | undefined): void {
    const claudeTarget = this.resolvedClaudeTarget
    if (authPreparation?.usageError) {
      this.lastClaudeAuthSnapshot = null
      return
    }
    // The default can change during a poll, even without a settings change.
    if (!matchesClaudeTarget(claudeTarget, authPreparation?.readingAccount)) {
      return
    }
    const snapshot = {
      // System Default uses the user config folder without injecting a managed one.
      configDir: normalizeClaudeConfigDir(
        authPreparation?.envPatch.CLAUDE_CONFIG_DIR ??
          (claudeTarget.runtime === 'host'
            ? (getClaudeProfileRouter()?.userConfigDir() ?? readUserClaudeConfigDir(process.env))
            : null)
      ),
      home:
        claudeTarget.runtime === 'wsl' && authPreparation
          ? (authPreparation.wslLinuxConfigDir ?? toWslExecutionSpace(authPreparation.configDir))
          : authPreparation?.configDir,
      provenance: authPreparation?.provenance ?? 'system',
      readingAccount: authPreparation?.readingAccount
    }
    if (
      !matchesClaudeUsageAccount(this.liveClaudeUsage, snapshot) ||
      this.liveClaudeUsage?.usageMetadata?.authProvenance !== snapshot.provenance ||
      (this.lastClaudeAuthSnapshot && snapshot.configDir !== this.lastClaudeAuthSnapshot.configDir)
    ) {
      this.liveClaudeUsage = null
    }
    this.lastClaudeAuthSnapshot = snapshot
    const pending = this.pendingClaudeReceipts
    if (pending) {
      this.pendingClaudeReceipts = undefined
      for (const { event, source } of pending.receipts) {
        if (matchesClaudeTarget(claudeTarget, source) && this.isProviderUsageEnabled('claude')) {
          this.acceptLiveClaudeRateLimits(event)
        }
      }
    }
  }
}
