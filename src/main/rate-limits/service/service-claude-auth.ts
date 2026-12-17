import { RateLimitServiceLiveUsage } from './service-live-usage'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import type { NormalizedClaudeAccountSelectionTarget } from '../../claude-accounts/selection/runtime-selection'
import { readUserClaudeConfigDir } from '../../claude-accounts/profiles/claude-profile-paths'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import { claudeStatusLineTarget } from '../../agent-hooks/observations/claude-statusline-target'
import type { RateLimitRuntimeTarget } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { normalizeClaudeConfigDir } from './service-types'

type PendingReceipts = {
  generation: number
  target: NormalizedClaudeAccountSelectionTarget
  events: { event: ClaudeStatusLineRateLimits; source: RateLimitRuntimeTarget }[]
}

export abstract class RateLimitServiceClaudeAuth extends RateLimitServiceLiveUsage {
  private pendingReceipts?: PendingReceipts

  ingestLiveClaudeRateLimits(
    event: ClaudeStatusLineRateLimits,
    source = claudeStatusLineTarget(event.paneKey)
  ): void {
    const target = this.claudeFetchTarget
    if (
      this.publicationStopped ||
      !source ||
      source.runtime !== target.runtime ||
      (target.wslDistro && source.wslDistro !== target.wslDistro.toLowerCase())
    ) {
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
    const generation = this.claudeFetchGeneration
    const pending = this.pendingReceipts
    if (pending?.generation === generation && this.isSameClaudeTarget(pending.target, target)) {
      pending.events.push({ event, source })
      return
    }
    // Both startup and the permanent hook can post before the first poll. Prepare only auth.
    const batch = { generation, target, events: [{ event, source }] }
    this.pendingReceipts = batch
    void resolve(target)
      .then((auth) => {
        if (this.pendingReceipts === batch && !this.publicationStopped) {
          this.rememberClaudeAuthSnapshot(auth, generation, target)
        }
      })
      .catch((error: unknown) => {
        console.warn('[rate-limits] Failed to prepare Claude status-line attribution:', error)
      })
      .finally(() => {
        if (this.pendingReceipts === batch) {
          this.pendingReceipts = undefined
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
    // A stopped distro can wake before the next poll. Leave any receipt resolution in flight.
    if (authPreparation?.usageError) {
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
      this.liveClaudeUsage?.usageMetadata?.authProvenance !== snapshot.provenance ||
      (this.lastClaudeAuthSnapshot && snapshot.configDir !== this.lastClaudeAuthSnapshot.configDir)
    ) {
      this.liveClaudeUsage = null
    }
    this.lastClaudeAuthSnapshot = snapshot
    const pending = this.pendingReceipts
    if (
      pending?.generation === claudeGeneration &&
      this.isSameClaudeTarget(pending.target, claudeTarget)
    ) {
      this.pendingReceipts = undefined
      for (const { event, source } of pending.events) {
        this.acceptRawClaudeRateLimits(event, source)
      }
    }
  }
}
