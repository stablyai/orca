import { RateLimitServiceResultPolicy } from './service-result-policy'
import { runMuseOnlyUsageCycle, type MuseOnlyCycleHost } from './service-muse-usage-fetch'
import type { MuseQuotaProbeSettingsResolver } from './service-types'

export abstract class RateLimitServiceMuseHost extends RateLimitServiceResultPolicy {
  setMuseQuotaProbeSettingsResolver(resolver: MuseQuotaProbeSettingsResolver): void {
    this.museQuotaProbeSettingsResolver = resolver
  }

  protected museUsageHost(): MuseOnlyCycleHost {
    return {
      isEnabled: () => this.providerUsageGate.isEnabled('muse', this.usageViewers > 0),
      providerSignal: () => this.providerUsageGate.signal('muse'),
      getCurrent: () => this.state.muse,
      setCurrent: (muse) => this.updateState({ ...this.state, muse }),
      getProbeSettings: () => this.museQuotaProbeSettingsResolver?.(),
      withFetchingStatus: (prev) => this.withFetchingStatus(prev, 'muse'),
      applyStalePolicy: (fresh, prev) => this.applyStalePolicy(fresh, prev),
      onSettled: (reading) => this.trackActiveFailureStreak('muse', reading)
    }
  }

  protected async runFetchMuseOnlyCycle(
    signal: AbortSignal,
    options?: { force?: boolean; allowProbe?: boolean }
  ): Promise<void> {
    await runMuseOnlyUsageCycle(this.museUsageHost(), signal, options)
  }

  protected takeQueuedMuseFetch(): ((signal: AbortSignal) => Promise<void>) | null {
    if (!this.museOnlyFetchQueued) {
      return null
    }
    const { allowProbe } = this.museOnlyFetchQueued
    this.museOnlyFetchQueued = false
    return (signal) => this.runFetchMuseOnlyCycle(signal, { force: true, allowProbe })
  }
}
