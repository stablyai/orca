import { hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { getManagedDataAccountService } from '../../managed-data-accounts/service'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { RateLimitServiceFullCyclePreparation } from './service-full-cycle-preparation'
import {
  settleSiblingProviderFetch,
  settleSiblingProviderResult
} from './service-sibling-provider-result'

export abstract class RateLimitServiceDevinUsage extends RateLimitServiceFullCyclePreparation {
  private detachDevinSelection: (() => void) | undefined
  private lastDevinAccountId: string | null | undefined

  protected abstract refreshIfWatched(): Promise<void>

  protected watchDevinAccountSelection(): void {
    if (this.detachDevinSelection || !hasAppEnvironment()) {
      return
    }
    const accounts = getManagedDataAccountService()
    const selection = () => {
      try {
        return accounts.list('devin').activeAccountId
      } catch {
        return undefined
      }
    }
    const invalidateDevinReading = (): boolean => {
      const next = selection()
      if (next === this.lastDevinAccountId) {
        return false
      }
      this.lastDevinAccountId = next
      this.devinFetchGeneration += 1
      this.abortProviderUsage('devin')
      this.providerUsageGate.clearSuspendedReading('devin')
      const enabled = this.isProviderUsageEnabled('devin')
      this.updateState({
        ...this.state,
        devin: enabled ? null : providerDisabledUsageSnapshot('devin')
      })
      return enabled
    }

    // Reconcile retained quota without bypassing the startup refresh policy.
    invalidateDevinReading()
    this.detachDevinSelection = accounts.onChanged(() => {
      if (!invalidateDevinReading()) {
        return
      }
      if (this.isFetching) {
        this.fullFetchQueued ??= { force: false }
      } else {
        void this.refreshIfWatched()
      }
    })
  }

  protected stopDevinAccountSelection(): void {
    this.detachDevinSelection?.()
    this.detachDevinSelection = undefined
  }

  protected async refreshDevinUsage(signal: AbortSignal, force: boolean): Promise<void> {
    if (!this.isProviderUsageEnabled('devin')) {
      this.updateState({ ...this.state, devin: providerDisabledUsageSnapshot('devin') })
      return
    }
    if (!force && this.shouldSkipAutomatedFetch('devin', this.state.devin)) {
      return
    }
    const requestSignal = this.providerUsageFetchSignal('devin', signal)
    const settled = await settleSiblingProviderFetch(
      import('../providers/devin/devin-usage-fetcher').then(({ fetchDevinRateLimits }) =>
        fetchDevinRateLimits(requestSignal)
      )
    )
    if (!requestSignal.aborted && this.isProviderUsageEnabled('devin')) {
      this.updateState({ ...this.state, devin: settleSiblingProviderResult('devin', settled) })
    }
  }
}
