import type { RateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeUsageProxySettings } from '../providers/claude/claude-settings-proxy'
import type { ActiveReadings } from './active-readings'
import { AntigravityChatBilling } from './antigravity-chat-billing'
import { AntigravityFetchLane } from './antigravity-fetch-lane'
import { AntigravityTargetUsage } from './antigravity-target-usage'
import { AntigravityUsageAccounts } from './antigravity-usage-accounts'
import { AntigravityUsageCycle } from './antigravity-usage-cycle'
import type { FailureBackoff } from './failure-backoff'
import type { FetchCycles } from './fetch-cycles'
import { InactiveAntigravityUsage } from './inactive-antigravity-usage'
import type { ProviderUsageGate } from './provider-usage-gate'
import type { UsageReadingHistory } from './usage-reading-history'

/** Antigravity keeps many accounts behind one slow CLI, so it is read apart from the other providers. */
export class AntigravityUsage {
  readonly lane: AntigravityFetchLane
  readonly accounts: AntigravityUsageAccounts
  readonly inactive: InactiveAntigravityUsage
  readonly targetUsage: AntigravityTargetUsage
  readonly billing: AntigravityChatBilling

  constructor(deps: {
    gate: ProviderUsageGate
    readings: ActiveReadings
    backoff: FailureBackoff
    history: UsageReadingHistory
    cycles: FetchCycles
    isStopped: () => boolean
    isDue: (now: number) => boolean
    push: () => void
    getState: () => Promise<RateLimitState>
    networkProxySettings: () => ClaudeUsageProxySettings | undefined
    onLaneSettled: () => void
  }) {
    this.lane = new AntigravityFetchLane({
      ...deps,
      target: () => this.accounts.target,
      inactivePass: () => this.inactive.pass,
      runCycle: (signal, options) => cycle.run(signal, options),
      onSettled: deps.onLaneSettled
    })
    const { lane } = this
    this.accounts = new AntigravityUsageAccounts({
      ...deps,
      lane,
      abortFetch: () => this.abortFetch()
    })
    const { accounts } = this
    const cycle = new AntigravityUsageCycle({
      ...deps,
      lane,
      accounts,
      confirmSignedIn: (target, accountId) => this.inactive.confirmSignedIn(target, accountId)
    })
    this.inactive = new InactiveAntigravityUsage({ ...deps, lane, accounts })
    this.targetUsage = new AntigravityTargetUsage({ ...deps, lane, accounts })
    this.billing = new AntigravityChatBilling(deps.gate, deps.readings, deps.push)
  }

  abortFetch(): void {
    this.lane.abort()
    this.inactive.dropQueued()
  }

  stop(): void {
    this.abortFetch()
    this.targetUsage.abortAll()
    this.inactive.forget()
  }

  /** Antigravity usage was turned off. */
  suspend(): void {
    this.lane.queued = null
    this.lane.startedAt = 0
    this.targetUsage.abortAll()
    this.lane.inFlightAborted ||= this.lane.isFetching
  }
}
