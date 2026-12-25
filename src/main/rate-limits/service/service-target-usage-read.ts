import type {
  AntigravityTargetUsageRead,
  ClaudeRateLimitResetResult,
  RateLimitRuntimeTarget,
  RuntimeTargetUsageRead,
  UseClaudeResetGrantRequest
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  antigravityTargetUsageReadError,
  executeAntigravityTargetUsageRead,
  resolveNormalizedAntigravityTargetKey
} from './antigravity-target-usage-read'
import { hostSystemDefaultUsageId } from '../../../shared/agent-accounts/host-system-default-usage'
import { RuntimeTargetUsageReader } from './runtime-target-usage-reader'
import { RateLimitServiceAccountRefresh } from './service-account-refresh'

const ANTIGRAVITY_TARGET_KEY_RESOLVE_TIMEOUT_MS = 10_000

export abstract class RateLimitServiceTargetUsageRead extends RateLimitServiceAccountRefresh {
  private readonly runtimeTargetUsage = new RuntimeTargetUsageReader({
    providerUsageAbortSignal: (provider) => this.providerUsageAbortSignal(provider),
    isProviderUsageEnabled: (provider) => this.isProviderUsageEnabled(provider),
    isClaudeOAuthUsageEnabled: () => this.isClaudeOAuthUsageEnabled(),
    networkProxySettings: () => this.networkProxySettingsResolver?.(),
    prepareClaudeAuth: (target) => this.claudeAuthPreparationResolver?.(target),
    shouldAllowClaudePtyFallback: (preparation) => this.shouldAllowClaudePtyFallback(preparation),
    shouldAllowClaudeUsagePanelSupplement: () => this.shouldAllowClaudeUsagePanelSupplement(),
    resolveCodexHome: (target) => this.resolveCodexHome(target),
    getMissingWslCodexHomeResult: (target) => this.getMissingWslCodexHomeResult(target)
  })

  private selectedHostClaudeAccountIdResolver: (() => string | null) | null = null

  setSelectedHostClaudeAccountIdResolver(resolver: () => string | null): void {
    this.selectedHostClaudeAccountIdResolver = resolver
  }

  async useClaudeResetGrant(
    options: UseClaudeResetGrantRequest
  ): Promise<ClaudeRateLimitResetResult> {
    if (this.publicationStopped || this.claudeResetInFlight) {
      return { outcome: this.publicationStopped ? 'staleOffer' : 'failed' }
    }
    const readSelected = this.selectedHostClaudeAccountIdResolver
    if (!readSelected) {
      return { outcome: 'staleOffer' }
    }
    const generation = this.claudeFetchGeneration
    const controller = this.beginFetchCycle()
    this.claudeResetInFlight = true
    try {
      const { executeClaudeResetGrant } =
        await import('../providers/claude/claude-reset-grant-client')
      const isStopped = (): boolean => this.publicationStopped || controller.signal.aborted
      const isChargedAccountActive = (): boolean =>
        !isStopped() &&
        this.claudeFetchTarget.runtime === 'host' &&
        options.accountId === readSelected()
      const host = { runtime: 'host' as const, wslDistro: null }
      return await executeClaudeResetGrant({
        grantId: options.grantId,
        requestId: options.requestId,
        signal: controller.signal,
        isStale: () => !isChargedAccountActive() || this.claudeFetchGeneration !== generation,
        isStopped,
        isChargedAccountActive,
        resolveAuthPreparation: () => this.claudeAuthPreparationResolver?.(host),
        getCurrentReading: () => this.usageReading('claude'),
        getNetworkProxySettings: () => this.networkProxySettingsResolver?.(),
        refreshClaude: (redeemed) => {
          if (redeemed && this.claudeFetchGeneration === generation) {
            this.noteQuotaReset('claude', Date.now())
          }
          return isStopped()
            ? Promise.resolve()
            : this.fetchClaudeOnly({ force: true, explicit: true, allowDisabled: true })
        },
        invalidateChargedAccountCache: () => {
          this.inactiveClaudeAccountsGeneration += 1
          const key = options.accountId ?? hostSystemDefaultUsageId('claude', { runtime: 'host' })
          if (key) {
            this.inactiveClaudeCache.delete(key)
          }
        },
        getState: () => this.getState()
      })
    } finally {
      this.finishFetchCycle(controller)
      this.claudeResetInFlight = false
    }
  }

  /** A WSL distro's selected-account readings; never switches this desktop's fetch target or publishes state (#42644). */
  readUsageForRuntimeTarget(
    ...args: Parameters<RuntimeTargetUsageReader['read']>
  ): Promise<RuntimeTargetUsageRead> {
    return this.runtimeTargetUsage.read(...args)
  }

  /** A WSL distro's Antigravity reading on its own lane; never switches this desktop's fetch target or publishes state. */
  async readAntigravityUsageForTarget(
    target: RateLimitRuntimeTarget,
    explicit = false
  ): Promise<AntigravityTargetUsageRead> {
    if (target.runtime === 'wsl' && process.platform !== 'win32') {
      return {
        reading: antigravityTargetUsageReadError(new Error('WSL is not available on this device.')),
        accounts: []
      }
    }
    const providerSignal = this.providerUsageAbortSignal('antigravity')
    const isStoppedOrDisabled = (): boolean =>
      this.publicationStopped ||
      providerSignal.aborted ||
      !this.isProviderUsageEnabled('antigravity')
    if (isStoppedOrDisabled()) {
      return { reading: null, accounts: [] }
    }
    const resolveSignal = AbortSignal.any([
      AbortSignal.timeout(ANTIGRAVITY_TARGET_KEY_RESOLVE_TIMEOUT_MS),
      providerSignal
    ])
    const targetKey = await resolveNormalizedAntigravityTargetKey(target, resolveSignal)
    if (isStoppedOrDisabled()) {
      return { reading: null, accounts: [] }
    }
    return this.antigravityTargetUsageReads.run(targetKey, explicit, (flightSignal) =>
      executeAntigravityTargetUsageRead(
        {
          target,
          targetKey,
          explicit,
          providerSignal,
          isStoppedOrDisabled,
          getLiveFetchTarget: () => this.antigravityFetchTarget,
          getLiveGeneration: () => this.antigravityFetchGeneration,
          isLiveLaneFetching: () => this.isAntigravityFetching,
          waitForLiveLaneIdle: () => this.waitForAntigravityFetchIdle(),
          shouldRefreshLiveLaneNow: () =>
            !this.shouldSkipAutomatedFetch('antigravity', this.state.antigravity) &&
            this.shouldRefreshAntigravityNow(Date.now()),
          fetchLiveLane: (force) => this.fetchAntigravityOnly({ force, allowDisabled: false }),
          readLiveLaneSnapshot: () => ({
            reading: this.state.antigravity,
            accounts: this.antigravityAccounts
          }),
          recorder: this.antigravityAccountUsageRecorder,
          networkProxySettings: this.networkProxySettingsResolver?.()
        },
        flightSignal
      )
    )
  }
}
