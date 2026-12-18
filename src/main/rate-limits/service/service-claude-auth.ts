import { localAccountRuntimeTargetKey } from '../../../shared/agent-accounts/local-account-runtime'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { toWslExecutionSpace } from '../../../shared/file-access/wsl-paths'
import { getDefaultWslDistro } from '../../wsl/discovery/distro-catalog'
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

const MAX_PENDING_CLAUDE_RECEIPTS = 64

type PendingClaudeReceipts = {
  receipts: { event: ClaudeStatusLineRateLimits; source: RateLimitRuntimeTarget }[]
  lookup?: NormalizedClaudeAccountSelectionTarget
}

function currentClaudeTarget(
  target: NormalizedClaudeAccountSelectionTarget
): NormalizedClaudeAccountSelectionTarget {
  return target.runtime === 'wsl' && !target.wslDistro
    ? { runtime: 'wsl', wslDistro: getDefaultWslDistro({ cachedOnly: true }) }
    : target
}

function matchesClaudeTarget(
  target: NormalizedClaudeAccountSelectionTarget,
  source: RateLimitRuntimeTarget | undefined,
  allowDiscovery = false
): boolean {
  if (target.runtime === 'host') {
    return !source || (source.runtime === 'host' && !source.wslDistro)
  }
  return (
    source?.runtime === 'wsl' &&
    !!source.wslDistro &&
    ((allowDiscovery && !target.wslDistro) ||
      localAccountRuntimeTargetKey(target) === localAccountRuntimeTargetKey(source))
  )
}

export abstract class RateLimitServiceClaudeAuth extends RateLimitServiceLiveUsage {
  protected pendingClaudeReceipts?: PendingClaudeReceipts

  claudeSelectionKey(settings: GlobalSettings): string {
    const target = currentClaudeTarget(
      normalizeClaudeAccountSelectionTarget(getInitialClaudeRateLimitTarget(settings))
    )
    return JSON.stringify([
      localAccountRuntimeTargetKey(target),
      getSelectedClaudeAccountIdForTarget(settings, target)
    ])
  }

  setClaudeAuthPreparationResolver(resolver: ClaudeAuthPreparationResolver): void {
    this.claudeAuthPreparationResolver = resolver
  }

  setClaudeFetchTarget(target?: ClaudeAccountSelectionTarget): void {
    const next = normalizeClaudeAccountSelectionTarget(target)
    if (!this.isSameClaudeTarget(this.claudeFetchTarget, next)) {
      this.clearAccountObservationState('claude')
    }
    this.claudeFetchTarget = next
  }

  setClaudeOAuthUsageEnabledResolver(resolver: ClaudeOAuthUsageEnabledResolver): void {
    this.claudeOAuthUsageEnabledResolver = resolver
  }

  setInactiveClaudeAccountsResolver(resolver: () => InactiveClaudeAccount[]): void {
    this.inactiveClaudeAccountsResolver = resolver
    this.inactiveClaudeAccountsGeneration += 1
  }

  protected isSameClaudeTarget(
    left: NormalizedClaudeAccountSelectionTarget,
    right: NormalizedClaudeAccountSelectionTarget
  ): boolean {
    return localAccountRuntimeTargetKey(left) === localAccountRuntimeTargetKey(right)
  }

  protected isClaudeOAuthUsageEnabled(): boolean {
    return this.claudeOAuthUsageEnabledResolver?.() ?? true
  }

  protected claudeReadingForTarget(
    reading: ProviderRateLimits | null,
    target = currentClaudeTarget(this.claudeFetchTarget)
  ): ProviderRateLimits | null {
    const source =
      reading?.usageMetadata?.readingAccount ?? reading?.usageMetadata?.attemptedAccount
    if (!source && reading && !hasUsageWindows(reading)) {
      return reading
    }
    return matchesClaudeTarget(target, source) ? reading : null
  }

  protected discardFormerClaudeDistro(target = currentClaudeTarget(this.claudeFetchTarget)): void {
    if (this.claudeFetchTarget.runtime !== 'wsl' || this.claudeFetchTarget.wslDistro) {
      return
    }
    // Discovery can change without a settings switch. Keep receipts awaiting the new distro.
    if (
      this.lastClaudeAuthSnapshot &&
      !matchesClaudeTarget(target, this.lastClaudeAuthSnapshot.readingAccount)
    ) {
      this.lastClaudeAuthSnapshot = null
    }
    this.liveClaudeUsage = this.claudeReadingForTarget(this.liveClaudeUsage, target)
    const suspended = this.providerUsageGate.peekSuspendedReading('claude')
    if (suspended && !this.claudeReadingForTarget(suspended, target)) {
      this.providerUsageGate.clearSuspendedReading('claude')
    }
    const active = this.state.claude
    if (active && !this.claudeReadingForTarget(active, target)) {
      this.lastClaudeCheckCompletedAt = null
      this.updateState({
        ...this.state,
        claude: this.isClaudeOAuthUsageEnabled()
          ? claudeUsageUnavailable()
          : claudeOAuthUsageDisabledResult()
      })
    }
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
    const target = currentClaudeTarget(this.claudeFetchTarget)
    const matchesSource = matchesClaudeTarget(target, source, true)
    if (
      this.lastClaudeAuthSnapshot &&
      matchesClaudeTarget(target, this.lastClaudeAuthSnapshot.readingAccount)
    ) {
      if (matchesSource) {
        this.acceptLiveClaudeRateLimits(event)
      }
      return
    }
    this.discardFormerClaudeDistro(target)
    if (!matchesSource || !this.claudeAuthPreparationResolver) {
      return
    }
    const pending: PendingClaudeReceipts = (this.pendingClaudeReceipts ??= { receipts: [] })
    if (pending.receipts.length >= MAX_PENDING_CLAUDE_RECEIPTS) {
      pending.receipts.shift()
    }
    pending.receipts.push({ event, source })
    void this.resolvePendingClaudeReceipts(pending, target)
  }

  private async resolvePendingClaudeReceipts(
    pending: PendingClaudeReceipts,
    target: NormalizedClaudeAccountSelectionTarget
  ): Promise<void> {
    const resolve = this.claudeAuthPreparationResolver
    if (!resolve || (pending.lookup && this.isSameClaudeTarget(pending.lookup, target))) {
      return
    }
    pending.lookup = target
    try {
      const auth = await resolve(this.claudeFetchTarget)
      if (this.pendingClaudeReceipts === pending && pending.lookup === target) {
        this.applyClaudeAuthSnapshot(auth)
      }
    } catch (error) {
      console.warn('[rate-limits] Failed to prepare Claude status-line attribution:', error)
    } finally {
      // A failed lookup leaves the receipts for a refresh or the next post.
      if (this.pendingClaudeReceipts === pending && pending.lookup === target) {
        pending.lookup = undefined
        const current = currentClaudeTarget(this.claudeFetchTarget)
        this.discardFormerClaudeDistro(current)
        if (
          !this.isSameClaudeTarget(target, current) &&
          pending.receipts.some(({ source }) => matchesClaudeTarget(current, source))
        ) {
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
    // A switch during resolver await invalidates attribution; never restore the outgoing configDir.
    if (
      claudeGeneration !== this.claudeFetchGeneration ||
      !this.isSameClaudeTarget(claudeTarget, this.claudeFetchTarget)
    ) {
      return
    }
    this.applyClaudeAuthSnapshot(authPreparation)
  }

  private applyClaudeAuthSnapshot(authPreparation: ClaudeRuntimeAuthPreparation | undefined): void {
    const claudeTarget = currentClaudeTarget(this.claudeFetchTarget)
    this.discardFormerClaudeDistro(claudeTarget)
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
