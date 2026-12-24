import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { providerDisabledUsageSnapshot } from '../disabled-usage-snapshot'
import {
  settleSiblingProviderFetch,
  settleSiblingProviderResult,
  type SettledProviderResult
} from '../service-sibling-provider-result'
import type { FullFetchOptions } from '../service-types'
import type { SiblingProviderHost } from './sibling-provider-host'

type FireworksNexusFetchOutcome = {
  settled: SettledProviderResult
  skipped: boolean
}

export class FireworksNexusUsage {
  configured = false
  private generation = 0

  constructor(
    private readonly host: Pick<
      SiblingProviderHost,
      | 'applyStalePolicy'
      | 'currentState'
      | 'isProviderUsageEnabled'
      | 'providerUsageAbortSignal'
      | 'trackActiveFailureStreak'
      | 'updateState'
      | 'withFetchingStatus'
    >
  ) {}

  private startProbe(options: {
    signal: AbortSignal
    enabled: boolean
    rateLimitedUntilMs?: number
    previous: ProviderRateLimits | null
  }): Promise<FireworksNexusFetchOutcome> {
    if (!options.enabled) {
      return Promise.resolve({
        settled: { status: 'fulfilled', value: providerDisabledUsageSnapshot('fireworks-nexus') },
        skipped: true
      })
    }
    // Respect an active Retry-After hold unless this refresh was forced.
    if (options.rateLimitedUntilMs && Date.now() < options.rateLimitedUntilMs) {
      return Promise.resolve({
        settled: {
          status: 'fulfilled',
          value: options.previous ?? providerDisabledUsageSnapshot('fireworks-nexus')
        },
        skipped: true
      })
    }
    return settleSiblingProviderFetch(
      import('../../providers/fireworks-nexus/fireworks-nexus-fetcher').then(
        ({ fetchFireworksNexusUsage }) =>
          options.signal.aborted
            ? providerDisabledUsageSnapshot('fireworks-nexus')
            : fetchFireworksNexusUsage({ signal: options.signal })
      )
    ).then((settled) => ({ settled, skipped: false }))
  }

  private observe(reading: ProviderRateLimits | null): void {
    const provenance = reading?.usageMetadata?.authProvenance
    if (provenance !== undefined && provenance !== 'unverified') {
      this.configured = true
    }
  }

  private resolveReading(
    outcome: FireworksNexusFetchOutcome,
    previous: ProviderRateLimits | null,
    aborted: boolean
  ): ProviderRateLimits | null {
    if (!this.host.isProviderUsageEnabled('fireworks-nexus')) {
      return providerDisabledUsageSnapshot('fireworks-nexus')
    }
    if (outcome.skipped || aborted) {
      return previous
    }
    const reading = settleSiblingProviderResult('fireworks-nexus', outcome.settled)
    this.host.trackActiveFailureStreak('fireworks-nexus', reading)
    return this.host.applyStalePolicy(reading, previous)
  }

  startFullCycle(signal: AbortSignal, options?: FullFetchOptions) {
    const previous = this.host.currentState().fireworksNexus
    const enabled = this.host.isProviderUsageEnabled('fireworks-nexus')
    // Disabled at cycle start: keep a manual explicit reading rather than replacing it.
    if (!enabled) {
      if (previous === null) {
        this.host.updateState({
          ...this.host.currentState(),
          fireworksNexus: providerDisabledUsageSnapshot('fireworks-nexus')
        })
      }
      return { promise: Promise.resolve(), abort: () => {} }
    }
    const providerSignal = this.host.providerUsageAbortSignal('fireworks-nexus')
    const cycle = new AbortController()
    const combined = AbortSignal.any([signal, providerSignal, cycle.signal])
    const generation = ++this.generation
    const pending = this.host.withFetchingStatus(previous, 'fireworks-nexus')
    if (pending !== previous) {
      this.host.updateState({ ...this.host.currentState(), fireworksNexus: pending })
    }
    const promise = this.startProbe({
      signal: combined,
      enabled,
      rateLimitedUntilMs: !options?.force ? previous?.usageMetadata?.retryAtMs : undefined,
      previous
    }).then((outcome) => {
      // A newer cycle owns the slot; never publish this cycle's reading over it.
      if (generation !== this.generation) {
        return
      }
      const reading = this.resolveReading(outcome, previous, combined.aborted)
      this.observe(reading)
      this.host.updateState({ ...this.host.currentState(), fireworksNexus: reading })
    })
    return { promise, abort: () => cycle.abort() }
  }

  async stopFullCycle(cycle: { abort: () => void; promise: Promise<unknown> }): Promise<void> {
    cycle.abort()
    await cycle.promise
  }

  async runCycle(signal: AbortSignal, options?: { force?: boolean }): Promise<void> {
    if (
      signal.aborted ||
      (!options?.force && !this.host.isProviderUsageEnabled('fireworks-nexus'))
    ) {
      return
    }
    const providerSignal = this.host.providerUsageAbortSignal('fireworks-nexus')
    const fetchSignal = options?.force ? signal : AbortSignal.any([signal, providerSignal])
    const generation = ++this.generation
    const stillValid = () =>
      !signal.aborted &&
      generation === this.generation &&
      (options?.force ||
        (!providerSignal.aborted && this.host.isProviderUsageEnabled('fireworks-nexus')))
    const previous = this.host.currentState().fireworksNexus
    this.host.updateState({
      ...this.host.currentState(),
      fireworksNexus: this.host.withFetchingStatus(previous, 'fireworks-nexus')
    })
    const settled = await settleSiblingProviderFetch(
      import('../../providers/fireworks-nexus/fireworks-nexus-fetcher').then(
        ({ fetchFireworksNexusUsage }) => fetchFireworksNexusUsage({ signal: fetchSignal })
      )
    )
    if (!stillValid()) {
      return
    }
    const fireworksNexus = settleSiblingProviderResult('fireworks-nexus', settled)
    this.host.trackActiveFailureStreak('fireworks-nexus', fireworksNexus)
    const reading = this.host.applyStalePolicy(fireworksNexus, previous)
    this.observe(reading)
    this.host.updateState({ ...this.host.currentState(), fireworksNexus: reading })
  }
}
