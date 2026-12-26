import type {
  InactiveAntigravityRead,
  RateLimitRuntimeTarget
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeUsageProxySettings } from '../providers/claude/claude-settings-proxy'
import type { AntigravityFetchLane } from './antigravity-fetch-lane'
import type { AntigravityUsageAccounts } from './antigravity-usage-accounts'
import type { FetchCycles } from './fetch-cycles'
import { publishedInactiveAntigravityReads } from './inactive-antigravity-read-status'
import type { ProviderUsageGate } from './provider-usage-gate'
import {
  startInactiveAntigravityFetch,
  type InactiveAntigravityQueueHost
} from './service-inactive-antigravity'

/** Usage of the saved Antigravity accounts that are not signed in. */
export class InactiveAntigravityUsage {
  private readonly state: InactiveAntigravityQueueHost['state'] = {
    inFlight: null,
    forceQueued: false,
    signInHolds: new Map(),
    lastReadAt: new Map(),
    readStatus: new Map(),
    inFlightProbes: new Map()
  }

  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      cycles: FetchCycles
      lane: AntigravityFetchLane
      accounts: AntigravityUsageAccounts
      isStopped: () => boolean
      push: () => void
      networkProxySettings: () => ClaudeUsageProxySettings | undefined
    }
  ) {}

  get pass(): Promise<void> | null {
    return this.state.inFlight
  }

  fetch(force: boolean): Promise<void> {
    return startInactiveAntigravityFetch(this.host(), force)
  }

  publishedReads(): InactiveAntigravityRead[] {
    const { accounts } = this.deps
    return publishedInactiveAntigravityReads(this.state.readStatus, accounts.target, accounts.list)
  }

  /** A good reading while signed in ends whatever an earlier inactive read found out about the account. */
  confirmSignedIn(target: RateLimitRuntimeTarget, accountId: string): void {
    // Inactive reads, and so these marks, cover only this host's own accounts.
    if (target.runtime === 'host') {
      this.state.signInHolds.delete(accountId)
      this.state.readStatus.delete(accountId)
    }
  }

  dropQueued(): void {
    this.state.forceQueued = false
  }

  forget(): void {
    this.dropQueued()
    this.state.signInHolds.clear()
    this.state.lastReadAt.clear()
    this.state.readStatus.clear()
    this.state.inFlightProbes.clear()
  }

  private host(): InactiveAntigravityQueueHost {
    const { gate, cycles, lane, accounts, push } = this.deps
    return {
      state: this.state,
      target: () => accounts.target,
      recorder: () => accounts.recorder,
      beginCycle: () => {
        const controller = cycles.begin()
        return {
          controller,
          signal: AbortSignal.any([gate.fetchSignal('antigravity', controller.signal), lane.signal])
        }
      },
      finishCycle: (controller) => cycles.finish(controller),
      isEnabled: () => gate.isEnabled('antigravity'),
      isStopped: this.deps.isStopped,
      isActiveLaneFetching: () => lane.isCycleRunning,
      waitForActiveLaneIdle: () => lane.waitForIdle(),
      antigravityGeneration: () => accounts.generation,
      networkProxySettings: this.deps.networkProxySettings,
      publishAccounts: (list, targetKey) => accounts.publish(list, targetKey),
      publishReadStatus: push
    }
  }
}
