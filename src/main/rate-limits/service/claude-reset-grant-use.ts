import { hostSystemDefaultUsageId } from '../../../shared/agent-accounts/host-system-default-usage'
import type {
  ClaudeRateLimitResetResult,
  ProviderRateLimits,
  RateLimitState,
  UseClaudeResetGrantRequest
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeUsageProxySettings } from '../providers/claude/claude-settings-proxy'
import type { ClaudeUsageAccount } from './claude-usage-account'
import type { FetchCycles } from './fetch-cycles'
import type { InactiveClaudeUsage } from './inactive-claude-usage'
import type { SharedFetchQueue } from './shared-fetch-queue'

/** Spends a Claude reset grant on the account it was offered to. */
export class ClaudeResetGrantUse {
  selectedAccountId: (() => string | null) | null = null

  constructor(
    private readonly deps: {
      claude: ClaudeUsageAccount
      inactiveClaude: InactiveClaudeUsage
      cycles: FetchCycles
      queue: SharedFetchQueue
      currentReading: () => ProviderRateLimits | null
      isStopped: () => boolean
      getState: () => Promise<RateLimitState>
      networkProxySettings: () => ClaudeUsageProxySettings | undefined
    }
  ) {}

  async use(options: UseClaudeResetGrantRequest): Promise<ClaudeRateLimitResetResult> {
    const { cycles, currentReading, networkProxySettings, queue, inactiveClaude } = this.deps
    if (this.deps.isStopped() || this.deps.claude.resetInFlight) {
      return { outcome: this.deps.isStopped() ? 'staleOffer' : 'failed' }
    }
    const readSelected = this.selectedAccountId
    if (!readSelected) {
      return { outcome: 'staleOffer' }
    }
    const generation = this.deps.claude.generation
    const source = this.deps.claude.readingSource
    const controller = cycles.begin()
    this.deps.claude.resetInFlight = true
    try {
      const { executeClaudeResetGrant } =
        await import('../providers/claude/claude-reset-grant-client')
      const isStopped = (): boolean => this.deps.isStopped() || controller.signal.aborted
      const isChargedAccountActive = (): boolean =>
        !isStopped() &&
        this.deps.claude.target.runtime === 'host' &&
        options.accountId === readSelected()
      const host = { runtime: 'host' as const, wslDistro: null }
      return await executeClaudeResetGrant({
        grantId: options.grantId,
        requestId: options.requestId,
        signal: controller.signal,
        isStale: () => !isChargedAccountActive() || this.deps.claude.generation !== generation,
        isStopped,
        isChargedAccountActive,
        resolveAuthPreparation: () => this.deps.claude.authResolver?.(host),
        getCurrentReading: currentReading,
        getNetworkProxySettings: networkProxySettings,
        refreshClaude: (redeemed) => {
          if (
            redeemed &&
            source &&
            source === this.deps.claude.readingSource &&
            generation === this.deps.claude.generation
          ) {
            this.deps.claude.readingSource = { ...source, redeemedAt: Date.now() }
          }
          return isStopped()
            ? Promise.resolve()
            : queue.fetchClaude({ force: true, explicit: true, allowDisabled: true })
        },
        invalidateChargedAccountCache: () => {
          inactiveClaude.discardRunningReads()
          const key = options.accountId ?? hostSystemDefaultUsageId('claude', { runtime: 'host' })
          if (key) {
            inactiveClaude.cache.delete(key)
          }
        },
        getState: this.deps.getState
      })
    } finally {
      cycles.finish(controller)
      this.deps.claude.resetInFlight = false
    }
  }
}
