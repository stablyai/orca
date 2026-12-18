import { RateLimitServiceLiveUsage, matchesClaudeUsageAccount } from './service-live-usage'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import type { InactiveClaudeAccount } from '../providers/claude/claude-managed-account-usage'
import {
  normalizeClaudeAccountSelectionTarget,
  type ClaudeAccountSelectionTarget,
  type NormalizedClaudeAccountSelectionTarget
} from '../../claude-accounts/selection/runtime-selection'
import { readUserClaudeConfigDir } from '../../claude-accounts/profiles/claude-profile-paths'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import { claudeStatusLineTarget } from '../../agent-hooks/observations/claude-statusline-target'
import type { RateLimitRuntimeTarget } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  type ClaudeAuthPreparationResolver,
  type ClaudeOAuthUsageEnabledResolver,
  normalizeClaudeConfigDir
} from './service-types'

function matchesClaudeTarget(
  target: NormalizedClaudeAccountSelectionTarget,
  source: RateLimitRuntimeTarget | undefined
): boolean {
  if (target.runtime === 'host') {
    return !source || (source.runtime === 'host' && !source.wslDistro)
  }
  return (
    source?.runtime === 'wsl' &&
    !!source.wslDistro &&
    (!target.wslDistro || source.wslDistro.toLowerCase() === target.wslDistro.toLowerCase())
  )
}

export abstract class RateLimitServiceClaudeAuth extends RateLimitServiceLiveUsage {
  protected pendingClaudeReceipts?: {
    event: ClaudeStatusLineRateLimits
    source: RateLimitRuntimeTarget
  }[]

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

  protected override clearAccountObservationState(provider: 'claude' | 'codex'): void {
    super.clearAccountObservationState(provider)
    if (provider === 'claude') {
      this.pendingClaudeReceipts = undefined
    }
  }

  ingestLiveClaudeRateLimits(
    event: ClaudeStatusLineRateLimits,
    source = claudeStatusLineTarget(event.paneKey)
  ): void {
    const target = this.claudeFetchTarget
    if (this.publicationStopped || !source || !matchesClaudeTarget(target, source)) {
      return
    }
    if (this.lastClaudeAuthSnapshot) {
      this.acceptRawClaudeRateLimits(event, source)
      return
    }
    const resolve = this.claudeAuthPreparationResolver
    if (!resolve) {
      return
    }
    if (this.pendingClaudeReceipts) {
      this.pendingClaudeReceipts.push({ event, source })
      return
    }
    // Refreshing the same selection supersedes a poll, but its receipts still belong to it.
    const batch = [{ event, source }]
    this.pendingClaudeReceipts = batch
    void resolve(target)
      .then((auth) => {
        if (this.pendingClaudeReceipts === batch) {
          this.applyClaudeAuthSnapshot(auth)
        }
      })
      .catch((error: unknown) => {
        console.warn('[rate-limits] Failed to prepare Claude status-line attribution:', error)
      })
      .finally(() => {
        if (this.pendingClaudeReceipts === batch) {
          this.pendingClaudeReceipts = undefined
        }
      })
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
    const claudeTarget = this.claudeFetchTarget
    // A stopped distro can wake before the next poll. Leave any receipt resolution in flight.
    if (
      authPreparation?.usageError ||
      !matchesClaudeTarget(claudeTarget, authPreparation?.readingAccount)
    ) {
      this.lastClaudeAuthSnapshot = null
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
      home: authPreparation?.configDir,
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
      for (const { event, source } of pending) {
        this.acceptRawClaudeRateLimits(event, source)
      }
    }
  }
}
