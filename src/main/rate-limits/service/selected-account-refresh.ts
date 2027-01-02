import { hasUsageData } from '#shared/agent-usage/display/usage-provider-windows'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '#shared/agent-accounts/host-system-default-usage'
import {
  normalizeCodexAccountSelectionTarget,
  type CodexAccountSelectionTarget
} from '#shared/agent-accounts/codex/codex-selection-lane'
import type {
  ProviderRateLimits,
  RateLimitState
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { usageLoginRefusedAt } from '#shared/agent-usage/rate-limits/usage-sign-out'
import {
  normalizeClaudeAccountSelectionTarget,
  type ClaudeAccountSelectionTarget
} from '../../claude-accounts/selection/runtime-selection'
import type { ActiveReadings } from './active-readings'
import type { ClaudeUsageAccount } from './claude-usage-account'
import type { CodexUsageAccount } from './codex-usage-account'
import type { CredentialChangeWatcher } from './credential-change-fingerprint'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import type { FailureBackoff } from './failure-backoff'
import type { InactiveClaudeUsage } from './inactive-claude-usage'
import type { InactiveCodexUsage } from './inactive-codex-usage'
import type { ProviderUsageGate } from './provider-usage-gate'
import type { InactiveClaudeCoordinatorState } from './service-inactive-claude-coordination'
import { resolveMuseDisabledSnapshot, type MuseUsageAccount } from './service-muse-usage-fetch'
import { withFetchingStatus } from './service-result-policy'
import type { SharedFetchQueue } from './shared-fetch-queue'
import { isSameUsageTarget } from './usage-reading-source'

/** Kept for the switcher, and a refused login so automatic switching doesn't return to it. */
function isWorthKeeping(
  reading: ProviderRateLimits,
  provider: 'claude' | 'codex',
  accountId: string
): boolean {
  const source = reading.usageMetadata?.readingAccount ?? reading.usageMetadata?.attemptedAccount
  return (
    (hasUsageData(reading) || usageLoginRefusedAt(reading, Date.now()) !== undefined) &&
    (!source || (source.accountId ?? HOST_SYSTEM_DEFAULT_USAGE_IDS[provider]) === accountId)
  )
}

/** Moves a provider's readings when its selected account, runtime or OAuth setting changes. */
export class SelectedAccountRefresh {
  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      readings: ActiveReadings
      backoff: FailureBackoff
      credentialWatcher: CredentialChangeWatcher
      claude: ClaudeUsageAccount
      codex: CodexUsageAccount
      muse: MuseUsageAccount
      inactiveClaude: InactiveClaudeUsage
      inactiveCodex: InactiveCodexUsage
      coord: InactiveClaudeCoordinatorState
      queue: SharedFetchQueue
      isStopped: () => boolean
      getState: () => Promise<RateLimitState>
    }
  ) {}

  setClaudeTarget(target?: ClaudeAccountSelectionTarget): void {
    const { claude, credentialWatcher } = this.deps
    const next = normalizeClaudeAccountSelectionTarget(target)
    if (!isSameUsageTarget(claude.target, next)) {
      credentialWatcher.clear('claude')
    }
    claude.target = next
  }

  setCodexTarget(target?: CodexAccountSelectionTarget): void {
    const { codex, credentialWatcher } = this.deps
    const next = normalizeCodexAccountSelectionTarget(target)
    if (!isSameUsageTarget(codex.target, next)) {
      credentialWatcher.clear('codex')
    }
    codex.target = next
  }

  async changeCodexAccount(
    outgoingAccountId?: string | null,
    target?: CodexAccountSelectionTarget,
    options?: { skipFetch?: boolean }
  ): Promise<RateLimitState> {
    const { codex, inactiveCodex } = this.deps
    const nextTarget = normalizeCodexAccountSelectionTarget(target)
    const same = isSameUsageTarget(codex.target, nextTarget)
    codex.target = nextTarget
    codex.generation += 1
    inactiveCodex.discardRunningReads()
    return this.finishAccountChange('codex', outgoingAccountId, same, options?.skipFetch)
  }

  async refreshCodexForTarget(
    target?: CodexAccountSelectionTarget,
    explicit = false
  ): Promise<RateLimitState> {
    const { codex, backoff, gate, readings, getState, queue } = this.deps
    const nextTarget = normalizeCodexAccountSelectionTarget(target)
    const targetChanged = !isSameUsageTarget(codex.target, nextTarget)
    codex.target = nextTarget
    codex.generation += 1
    backoff.streaks.codex = 0
    if (targetChanged) {
      codex.forgetObservations()
    }
    gate.clearSuspendedReading('codex')
    if (!explicit && !gate.isEnabled('codex')) {
      readings.set('codex', providerDisabledUsageSnapshot('codex'))
      return getState()
    }
    readings.set(
      'codex',
      withFetchingStatus(targetChanged ? null : readings.current.codex, 'codex')
    )
    await queue.fetchCodex({ force: true, allowDisabled: explicit })
    return getState()
  }

  async changeClaudeAccount(
    outgoingAccountId?: string | null,
    target?: ClaudeAccountSelectionTarget,
    options?: { skipFetch?: boolean }
  ): Promise<RateLimitState> {
    const { claude, coord, inactiveClaude } = this.deps
    claude.abortReads()
    const nextTarget = normalizeClaudeAccountSelectionTarget(target)
    const same = isSameUsageTarget(claude.target, nextTarget)
    void ((outgoingAccountId || !same) && (coord.explicitFreshDenial = null))
    claude.target = nextTarget
    inactiveClaude.discardRunningReads()
    inactiveClaude.prune()
    claude.generation += 1
    claude.lastCheckedAt = null
    return this.finishAccountChange('claude', outgoingAccountId, same, options?.skipFetch)
  }

  async refreshClaudeForTarget(
    target?: ClaudeAccountSelectionTarget,
    explicit = false
  ): Promise<RateLimitState> {
    const { claude, inactiveClaude, backoff, gate, coord, readings, getState, queue } = this.deps
    const nextTarget = normalizeClaudeAccountSelectionTarget(target)
    const targetChanged = !isSameUsageTarget(claude.target, nextTarget)
    claude.target = nextTarget
    claude.lastCheckedAt = null
    backoff.streaks.claude = 0
    gate.clearSuspendedReading('claude')
    if (targetChanged) {
      claude.generation += 1
      coord.explicitFreshDenial = null
      // The place shown before is now one of the others, and the new one no longer is.
      inactiveClaude.discardRunningReads()
      // Outgoing target posts must not land on the incoming target during the switch.
      claude.forgetObservations()
    }
    if (!explicit && !gate.isEnabled('claude')) {
      readings.set('claude', providerDisabledUsageSnapshot('claude'))
      return getState()
    }
    const prev = readings.current.claude
    const next = withFetchingStatus(targetChanged ? null : prev, 'claude')
    if ((targetChanged || prev?.status !== 'fetching') && next !== prev) {
      readings.set('claude', next)
    }
    const opts = { force: true, explicit, allowDisabled: explicit }
    return this.readAfter(queue.fetchClaude(opts))
  }

  private async readAfter(fetch: Promise<void>): Promise<RateLimitState> {
    await fetch
    return this.deps.getState()
  }

  // Retain only readings actually received from the terminal feed.
  discardClaudeOAuthUsage(): void {
    const { claude, inactiveClaude, backoff, gate, readings, queue } = this.deps
    claude.abortReads()
    claude.generation += 1
    inactiveClaude.discardRunningReads()
    inactiveClaude.forgetAll()
    claude.recordCheck(null)
    backoff.streaks.claude = 0
    gate.clearSuspendedReading('claude')
    if (!gate.isEnabled('claude')) {
      readings.set('claude', providerDisabledUsageSnapshot('claude'))
      return
    }
    readings.set('claude', claude.usageWithoutOAuth())
    if (!claude.login) {
      void queue.fetchClaude({ force: true })
    }
  }

  /** Another Perplexity home is another account: a failed first read must not leave the old one's figures up. */
  discardPerplexityUsage(): void {
    const { backoff, gate, readings } = this.deps
    gate.abort('perplexity')
    gate.clearSuspendedReading('perplexity')
    backoff.streaks.perplexity = 0
    readings.set(
      'perplexity',
      gate.isEnabled('perplexity')
        ? withFetchingStatus(null, 'perplexity')
        : providerDisabledUsageSnapshot('perplexity')
    )
  }

  syncMuseAccountSelection(
    activeAccountId: string | null,
    options?: { skipFetch?: boolean }
  ): void {
    const { muse } = this.deps
    if (muse.lastActiveAccountId === activeAccountId) {
      return
    }
    muse.lastActiveAccountId = activeAccountId
    void this.changeMuseAccount(options).catch(() => {})
  }

  async changeMuseAccount(options?: { skipFetch?: boolean }): Promise<RateLimitState> {
    const { muse, gate, readings, backoff, queue, isStopped, getState } = this.deps
    muse.generation += 1
    gate.abort('muse')
    gate.clearSuspendedReading('muse')
    backoff.streaks.muse = 0
    backoff.lastRetryAt.muse = 0
    const enabled = gate.isEnabled('muse')
    const shouldFetch = enabled && !options?.skipFetch && !isStopped()
    const next = enabled
      ? shouldFetch
        ? withFetchingStatus(null, 'muse')
        : null
      : resolveMuseDisabledSnapshot(null, gate.hasDisabledMuseOverride())
    readings.set('muse', next)
    if (shouldFetch) {
      await queue.fetchMuse()
    } else {
      queue.dropQueued('muse')
    }
    return getState()
  }

  private async finishAccountChange(
    p: 'claude' | 'codex',
    outId: string | null | undefined,
    sameTarget: boolean,
    skip?: boolean
  ): Promise<RateLimitState> {
    const { readings, inactiveClaude, inactiveCodex, backoff, gate, queue, getState } = this.deps
    const prev = readings.current[p]
    if (outId && prev && sameTarget && isWorthKeeping(prev, p, outId)) {
      ;(p === 'claude' ? inactiveClaude.cache : inactiveCodex.cache).set(outId, prev)
    }
    backoff.streaks[p] = 0
    this.deps[p].forgetObservations()
    gate.clearSuspendedReading(p)
    const on = gate.isEnabled(p)
    const next = on ? (skip ? null : withFetchingStatus(null, p)) : providerDisabledUsageSnapshot(p)
    readings.set(p, next)
    if (on && skip) {
      queue.dropQueued(p)
    } else if (on) {
      await (p === 'claude'
        ? queue.fetchClaude({ force: true })
        : queue.fetchCodex({ force: true }))
    }
    return getState()
  }
}
