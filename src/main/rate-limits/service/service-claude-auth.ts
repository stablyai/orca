import { localAccountRuntimeTargetKey } from '../../../shared/agent-accounts/local-account-runtime'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { toWslExecutionSpace } from '../../../shared/file-access/wsl-paths'
import {
  currentClaudeTarget,
  PendingClaudeReceipts,
  matchesClaudeTarget,
  sameClaudeTarget,
  type ClaudeUsageTarget
} from './claude-usage-target'
import { resolveWslDefaultDistro } from '../../wsl/discovery/wsl-default-distro'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { RateLimitServiceLiveUsage, matchesClaudeUsageAccount } from './service-live-usage'
import { hasUsageWindows } from './service-result-policy'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import type { InactiveClaudeAccount } from '../providers/claude/claude-managed-account-usage'
import {
  getSelectedClaudeAccountIdForTarget,
  normalizeClaudeAccountSelectionTarget,
  type ClaudeAccountSelectionTarget,
  type NormalizedClaudeAccountSelectionTarget
} from '../../claude-accounts/selection/runtime-selection'
import { getInitialClaudeRateLimitTarget } from '../providers/claude/claude-rate-limit-target'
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
  protected pendingClaudeReceipts?: PendingClaudeReceipts
  protected checkingClaudeDefault?: PendingClaudeReceipts

  claudeSelectionKey(settings: GlobalSettings): string {
    const target = currentClaudeTarget(
      normalizeClaudeAccountSelectionTarget(getInitialClaudeRateLimitTarget(settings))
    )
    return JSON.stringify([
      localAccountRuntimeTargetKey(target),
      getSelectedClaudeAccountIdForTarget(settings, target)
    ])
  }

  private selectedClaudeAccountId?: (target: RateLimitRuntimeTarget) => string | null
  private resolvedClaudeTarget: ClaudeUsageTarget = this.claudeFetchTarget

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
    return { sameRuntime, sameAccount: sameRuntime && previous.accountId === next.accountId }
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
      const pending = this.pendingClaudeReceipts
      if (pending) {
        // A removal can retire part of an unresolved batch without changing the target.
        const kept = pending.forTarget(target)
        this.pendingClaudeReceipts = kept
        if (kept && !kept.lookup && (target.wslDistro || pending.lookup)) {
          void this.resolvePendingClaudeReceipts(kept, target)
        }
      }
      return target
    }
    if (sameClaudeTarget(previous, target)) {
      return previous
    }
    this.resolvedClaudeTarget = target
    this.claudeFetchGeneration += 1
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

  protected shouldAllowClaudePtyFallback(
    authPreparation: ClaudeRuntimeAuthPreparation | undefined
  ): boolean {
    // Hidden Windows PTYs are less reliable; keep this supplement disabled.
    if (process.platform === 'win32') {
      return false
    }
    // System Default may read OAuth but must not launch Claude auth/browser flows.
    return !isSystemDefaultClaudeAuth(authPreparation)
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
    if (this.publicationStopped || !source) {
      return
    }
    const target = this.reconcileClaudeTarget()
    const selection = this.claudeFetchTarget
    if (!matchesClaudeTarget(target, source, !selection.wslDistro)) {
      if (
        process.platform === 'win32' &&
        target.wslDistro &&
        matchesClaudeTarget(selection, source, true)
      ) {
        const pending = this.checkingClaudeDefault ?? new PendingClaudeReceipts()
        pending.add(event, { ...source, accountId: this.selectedClaudeAccountId?.(source) })
        if (!this.checkingClaudeDefault) {
          this.checkingClaudeDefault = pending
          void this.checkClaudeDefault(pending)
        }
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
    const accountId =
      target.runtime === 'wsl' && !target.wslDistro
        ? this.selectedClaudeAccountId?.(source)
        : target.accountId
    pending.add(event, { ...source, accountId })
    void this.resolvePendingClaudeReceipts(pending, target)
  }

  // The first report from a different distro may be the only hint of --set-default.
  private async checkClaudeDefault(pending: PendingClaudeReceipts): Promise<void> {
    await resolveWslDefaultDistro({ refresh: true }).catch(() => null)
    if (this.checkingClaudeDefault !== pending) {
      return
    }
    this.checkingClaudeDefault = undefined
    const target = this.reconcileClaudeTarget()
    for (const { event, source } of pending.receipts) {
      if (sameClaudeTarget(target, source)) {
        this.ingestLiveClaudeRateLimits(event, source)
      }
    }
  }

  private async resolvePendingClaudeReceipts(
    pending: PendingClaudeReceipts,
    target: ClaudeUsageTarget
  ): Promise<void> {
    const resolve = this.claudeAuthPreparationResolver
    if (!resolve || (pending.lookup && sameClaudeTarget(pending.lookup, target))) {
      return
    }
    pending.lookup = target
    try {
      const auth = await resolve(this.claudeFetchTarget)
      this.reconcileClaudeTarget()
      if (this.pendingClaudeReceipts === pending && pending.lookup === target) {
        this.applyClaudeAuthSnapshot(auth)
      }
    } catch (error) {
      console.warn('[rate-limits] Failed to prepare Claude status-line attribution:', error)
    } finally {
      // A failed lookup leaves the receipts for a refresh or the next post.
      if (this.pendingClaudeReceipts === pending && pending.lookup === target) {
        pending.lookup = undefined
        const current = this.reconcileClaudeTarget()
        if (pending === this.pendingClaudeReceipts && !sameClaudeTarget(target, current)) {
          void this.resolvePendingClaudeReceipts(pending, current)
        }
      }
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
        if (matchesClaudeTarget(claudeTarget, source)) {
          this.acceptLiveClaudeRateLimits(event)
        }
      }
    }
  }
}
