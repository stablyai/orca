import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { RateLimitServiceFetchPolicy } from './service-fetch-policy'
import {
  resolveFireworksNexusCycleState,
  startFireworksNexusUsageFetch
} from './service-fireworks-nexus-usage-fetch'
import {
  settleSiblingProviderFetch,
  settleSiblingProviderResult
} from './service-sibling-provider-result'
import type { FullFetchOptions } from './service-types'

export abstract class RateLimitServiceFireworksNexusCycles extends RateLimitServiceFetchPolicy {
  protected startFireworksNexusFullCycle(signal: AbortSignal, options?: FullFetchOptions) {
    const previous = this.state.fireworksNexus
    const providerSignal = this.providerUsageAbortSignal('fireworks-nexus')
    const cycle = new AbortController()
    const combined = AbortSignal.any([signal, providerSignal, cycle.signal])
    const generation = ++this.fireworksNexusFetchGeneration
    const enabled = this.isProviderUsageEnabled('fireworks-nexus')
    const pending = enabled
      ? this.withFetchingStatus(previous, 'fireworks-nexus')
      : providerDisabledUsageSnapshot('fireworks-nexus')
    if (pending !== previous) {
      this.updateState({ ...this.state, fireworksNexus: pending })
    }
    const promise = startFireworksNexusUsageFetch({
      signal: combined,
      enabled,
      rateLimitedUntilMs: !options?.force ? previous?.usageMetadata?.retryAtMs : undefined,
      previous
    }).then((outcome) => {
      // A newer cycle owns the slot; never publish this cycle's reading over it.
      if (generation !== this.fireworksNexusFetchGeneration) {
        return
      }
      const reading = resolveFireworksNexusCycleState({
        enabledNow: this.isProviderUsageEnabled('fireworks-nexus'),
        aborted: combined.aborted,
        skipped: outcome.skipped,
        settled: outcome.settled,
        beforeFetch: previous,
        current: previous,
        applyStalePolicy: this.applyStalePolicy.bind(this),
        onSettled: (reading) => this.trackActiveFailureStreak('fireworks-nexus', reading)
      })
      this.updateState({ ...this.state, fireworksNexus: reading })
    })
    return { promise, abort: () => cycle.abort() }
  }

  protected async stopFireworksNexusFullCycle(cycle: {
    abort: () => void
    promise: Promise<unknown>
  }): Promise<void> {
    cycle.abort()
    await cycle.promise
  }

  protected async runFetchFireworksNexusOnlyCycle(
    signal: AbortSignal,
    force = false
  ): Promise<void> {
    if (signal.aborted || (!force && !this.isProviderUsageEnabled('fireworks-nexus'))) {
      return
    }
    const providerSignal = this.providerUsageAbortSignal('fireworks-nexus')
    const fetchSignal = force ? signal : AbortSignal.any([signal, providerSignal])
    const generation = ++this.fireworksNexusFetchGeneration
    const stillValid = () =>
      !signal.aborted &&
      generation === this.fireworksNexusFetchGeneration &&
      (force || (!providerSignal.aborted && this.isProviderUsageEnabled('fireworks-nexus')))
    const previous = this.state.fireworksNexus
    this.updateState({
      ...this.state,
      fireworksNexus: this.withFetchingStatus(previous, 'fireworks-nexus')
    })
    const settled = await settleSiblingProviderFetch(
      import('../providers/fireworks-nexus/fireworks-nexus-fetcher').then(
        ({ fetchFireworksNexusUsage }) => fetchFireworksNexusUsage({ signal: fetchSignal })
      )
    )
    if (!stillValid()) {
      return
    }
    const fireworksNexus = settleSiblingProviderResult('fireworks-nexus', settled)
    this.trackActiveFailureStreak('fireworks-nexus', fireworksNexus)
    this.updateState({
      ...this.state,
      fireworksNexus: this.applyStalePolicy(fireworksNexus, previous)
    })
  }
}
