import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { providerDisabledUsageSnapshot } from '../disabled-usage-snapshot'
import { hasKnownProvenanceChange } from '../service-result-policy'
import {
  settleSiblingProviderFetch,
  settleSiblingProviderResult,
  type SettledProviderResult
} from '../service-sibling-provider-result'
import type { SiblingProviderHost } from './sibling-provider-host'

type CopilotUsageFetchTask = {
  promise: Promise<SettledProviderResult>
  abort: () => void
  resolve: (settled: SettledProviderResult) => ProviderRateLimits | null
}

export class CopilotUsage {
  authConfigured = false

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

  /** Starts Copilot's part of a full cycle; the cycle applies what `resolve` returns. */
  start(signal: AbortSignal): CopilotUsageFetchTask {
    const enabledAtStart = this.host.isProviderUsageEnabled('copilot')
    const providerSignal = this.host.providerUsageAbortSignal('copilot')
    const previous = this.host.currentState().copilot
    const cycle = new AbortController()
    const fetchSignal = AbortSignal.any([signal, providerSignal, cycle.signal])
    const beforeFetch = enabledAtStart
      ? this.host.withFetchingStatus(previous, 'copilot')
      : providerDisabledUsageSnapshot('copilot')
    if (beforeFetch !== previous) {
      this.apply(beforeFetch)
    }
    const promise = settleSiblingProviderFetch(
      enabledAtStart
        ? import('../../providers/copilot/copilot-fetcher').then(
            async ({ fetchCopilotRateLimits }) => {
              if (fetchSignal.aborted) {
                return providerDisabledUsageSnapshot('copilot')
              }
              const result = await fetchCopilotRateLimits({ signal: fetchSignal })
              if (!fetchSignal.aborted) {
                this.authConfigured = result.configured
              }
              return result.rateLimits
            }
          )
        : Promise.resolve(beforeFetch)
    )
    return {
      promise,
      abort: () => cycle.abort(),
      resolve: (settled) => {
        const enabledNow = this.host.isProviderUsageEnabled('copilot')
        const shouldApply = enabledAtStart && enabledNow && !providerSignal.aborted
        const copilot = settleSiblingProviderResult('copilot', settled)
        if (shouldApply) {
          this.host.trackActiveFailureStreak('copilot', copilot)
        }
        if (!enabledNow) {
          return providerDisabledUsageSnapshot('copilot')
        }
        if (!shouldApply) {
          return this.host.currentState().copilot
        }
        return hasKnownProvenanceChange(previous, copilot)
          ? copilot
          : this.host.applyStalePolicy(copilot, previous)
      }
    }
  }

  async runCycle(signal: AbortSignal, options?: { force?: boolean }): Promise<void> {
    if (signal.aborted || (!options?.force && !this.host.isProviderUsageEnabled('copilot'))) {
      return
    }
    const providerSignal = this.host.providerUsageAbortSignal('copilot')
    const copilotSignal = options?.force ? signal : AbortSignal.any([signal, providerSignal])
    const isCancelled = (): boolean =>
      signal.aborted ||
      (!options?.force && (providerSignal.aborted || !this.host.isProviderUsageEnabled('copilot')))
    const { fetchCopilotRateLimits } = await import('../../providers/copilot/copilot-fetcher')
    if (isCancelled()) {
      return
    }
    const previous = this.host.currentState().copilot
    this.apply(this.host.withFetchingStatus(previous, 'copilot'))
    const result = await fetchCopilotRateLimits({ signal: copilotSignal }).catch((err) => ({
      configured: this.authConfigured,
      rateLimits: {
        provider: 'copilot' as const,
        session: null,
        weekly: null,
        monthly: null,
        buckets: [],
        updatedAt: Date.now(),
        error: err instanceof Error ? err.message : 'Unknown error',
        status: 'error' as const
      }
    }))
    if (isCancelled()) {
      return
    }
    this.authConfigured = result.configured
    this.host.trackActiveFailureStreak('copilot', result.rateLimits)
    this.apply(
      hasKnownProvenanceChange(previous, result.rateLimits)
        ? result.rateLimits
        : this.host.applyStalePolicy(result.rateLimits, previous)
    )
  }

  private apply(copilot: ProviderRateLimits): void {
    this.host.updateState({ ...this.host.currentState(), copilot })
  }
}
