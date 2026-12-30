import { hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { getManagedDataAccountService } from '../../managed-data-accounts/service'
import type { ActiveReadings } from './active-readings'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { shouldSkipAutomatedFetch, type FailureBackoff } from './failure-backoff'
import type { ProviderUsageGate } from './provider-usage-gate'
import {
  settleSiblingProviderFetch,
  settleSiblingProviderResult
} from './service-sibling-provider-result'

function selectedAccount(): string | null | undefined {
  try {
    return hasAppEnvironment() ? getManagedDataAccountService().list('devin').activeAccountId : null
  } catch {
    // An unreadable profile list never authorizes a System Default read.
    return undefined
  }
}

/** Live quota belongs only to the selected CLI profile on this host. */
export class DevinUsage {
  generation = 0
  private accountId: string | null | undefined

  constructor(
    private readonly gate: ProviderUsageGate,
    private readonly readings: ActiveReadings,
    private readonly backoff: FailureBackoff
  ) {}

  syncSelection(): boolean {
    const next = selectedAccount()
    if (next === this.accountId) {
      return false
    }
    this.accountId = next
    this.clear()
    return next !== undefined && this.gate.isEnabled('devin')
  }

  clear(): void {
    this.generation++
    this.gate.abort('devin')
    this.gate.clearSuspendedReading('devin')
    this.backoff.streaks.devin = 0
    this.backoff.lastRetryAt.devin = 0
    this.readings.set(
      'devin',
      this.accountId !== undefined && this.gate.isEnabled('devin')
        ? null
        : providerDisabledUsageSnapshot('devin')
    )
  }

  async refresh(cycle: AbortSignal, force: boolean): Promise<void> {
    this.syncSelection()
    const accountId = this.accountId
    if (accountId === undefined || !this.gate.isEnabled('devin')) {
      this.readings.set('devin', providerDisabledUsageSnapshot('devin'))
      return
    }
    if (!force && shouldSkipAutomatedFetch('devin', this.readings.current.devin)) {
      return
    }
    const signal = this.gate.fetchSignal('devin', cycle)
    const settled = await settleSiblingProviderFetch(
      import('../providers/devin/devin-usage-fetcher').then(({ fetchDevinRateLimits }) =>
        fetchDevinRateLimits(signal, accountId)
      )
    )
    // The gate also rejects A → B → A while the first A request is in flight.
    if (signal.aborted || !this.gate.isEnabled('devin')) {
      return
    }
    this.syncSelection()
    if (signal.aborted) {
      return
    }
    const fresh = settleSiblingProviderResult('devin', settled)
    const account = { accountId, runtime: 'host' as const, wslDistro: null }
    this.backoff.track('devin', fresh)
    this.readings.set('devin', {
      ...fresh,
      usageMetadata: {
        ...fresh.usageMetadata,
        attemptedAccount: account,
        readingAccount: fresh.status === 'ok' ? account : undefined
      }
    })
  }
}
