import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getHostKimiHome } from '../../../kimi/kimi-runtime-home'
import { providerDisabledUsageSnapshot } from '../disabled-usage-snapshot'
import type { KimiHomeResolver } from '../service-types'
import type { SiblingProviderHost } from './sibling-provider-host'

export class KimiUsage {
  // Runtime policy may change between cycles.
  homeResolver: KimiHomeResolver | null = null

  constructor(
    private readonly host: Pick<
      SiblingProviderHost,
      | 'applyStalePolicy'
      | 'currentState'
      | 'isProviderUsageEnabled'
      | 'lastActiveFailureRetryAtByProvider'
      | 'providerUsageAbortSignal'
      | 'trackWatchedProviderSettlement'
      | 'updateState'
      | 'watchHostCredential'
      | 'withFetchingStatus'
    >
  ) {}

  // WSL home resolution probes wsl.exe; chain it so other providers start immediately.
  async fetch(signal?: AbortSignal): Promise<ProviderRateLimits> {
    if (signal?.aborted) {
      return providerDisabledUsageSnapshot('kimi')
    }
    const [home, { fetchKimiRateLimits }] = await Promise.all([
      this.homeResolver?.(),
      import('../../providers/kimi/kimi-fetcher')
    ])
    if (signal?.aborted) {
      return providerDisabledUsageSnapshot('kimi')
    }
    const resolvedHome = home ?? {
      runtime: 'host' as const,
      wslDistro: null,
      path: getHostKimiHome()
    }
    await this.host.watchHostCredential('kimi', resolvedHome.runtime, resolvedHome.path, signal)
    if (signal?.aborted) {
      return providerDisabledUsageSnapshot('kimi')
    }
    return fetchKimiRateLimits({ home, signal })
  }

  async runCycle(signal: AbortSignal, options?: { allowDisabled?: boolean }): Promise<void> {
    if (signal.aborted) {
      return
    }
    const allowDisabled = options?.allowDisabled === true
    if (!allowDisabled && !this.host.isProviderUsageEnabled('kimi')) {
      this.apply(providerDisabledUsageSnapshot('kimi'))
      return
    }
    const providerSignal = this.host.providerUsageAbortSignal('kimi')
    const kimiSignal = allowDisabled ? signal : AbortSignal.any([signal, providerSignal])
    const previous = this.host.currentState().kimi
    const fetching = this.host.withFetchingStatus(previous, 'kimi')
    this.host.lastActiveFailureRetryAtByProvider.kimi = Date.now()
    this.apply(fetching)
    const kimi = await this.fetch(kimiSignal).catch((err): ProviderRateLimits => ({
      provider: 'kimi',
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: err instanceof Error ? err.message : 'Unknown error',
      status: 'error'
    }))
    if (
      signal.aborted ||
      (!allowDisabled && (providerSignal.aborted || !this.host.isProviderUsageEnabled('kimi')))
    ) {
      return
    }
    this.host.trackWatchedProviderSettlement('kimi', kimi)
    this.apply(this.host.applyStalePolicy(kimi, previous))
  }

  private apply(kimi: ProviderRateLimits): void {
    this.host.updateState({ ...this.host.currentState(), kimi })
  }
}
