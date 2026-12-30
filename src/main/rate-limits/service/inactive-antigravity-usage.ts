import { localAccountRuntimeTargetKey } from '#shared/agent-accounts/local-account-runtime'
import type { InactiveAntigravityRead } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeUsageProxySettings } from '../providers/claude/claude-settings-proxy'
import type { AntigravityFetchLane } from './antigravity-fetch-lane'
import type { AntigravityUsageAccounts } from './antigravity-usage-accounts'
import type { ExternalUsageService } from './external-usage-service'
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
      externalUsage?: ExternalUsageService
      isStopped: () => boolean
      push: () => void
      networkProxySettings: () => ClaudeUsageProxySettings | undefined
    }
  ) {}

  get pass(): Promise<void> | null {
    return this.state.inFlight
  }

  async fetch(force: boolean): Promise<void> {
    const { externalUsage, gate, accounts, isStopped } = this.deps
    // Why first: the native pass skips accounts whose external command just answered for them.
    if (externalUsage?.hasAnyExternal('antigravity') && gate.isEnabled('antigravity')) {
      await externalUsage.antigravity.refresh(accounts.list, { force })
      if (!isStopped()) {
        accounts.publish(accounts.list, localAccountRuntimeTargetKey(accounts.target))
      }
    }
    await startInactiveAntigravityFetch(this.host(), force)
  }

  publishedReads(): InactiveAntigravityRead[] {
    const { accounts } = this.deps
    return publishedInactiveAntigravityReads(this.state.readStatus, accounts.target, accounts.list)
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
      skipsNativeProbe: (accountId) => {
        const row = accounts.list.find((account) => account.accountId === accountId)
        return (
          this.deps.externalUsage?.antigravity.skipsNativeProbe(
            row ?? { accountId, email: null }
          ) ?? false
        )
      },
      publishReadStatus: push
    }
  }
}
