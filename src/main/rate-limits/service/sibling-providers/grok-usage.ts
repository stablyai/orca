import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { readGrokAuthSession } from '../../providers/grok/grok-auth'
import { providerDisabledUsageSnapshot } from '../disabled-usage-snapshot'
import { fetchGrokUsageWithCredentialWatch } from '../service-grok-usage-fetch'
import type { SiblingProviderHost } from './sibling-provider-host'

export class GrokUsage {
  authConfigured = readGrokAuthSession().status === 'ok'

  constructor(
    private readonly host: Pick<
      SiblingProviderHost,
      | 'applyStalePolicy'
      | 'currentState'
      | 'isProviderUsageEnabled'
      | 'providerUsageAbortSignal'
      | 'trackWatchedProviderSettlement'
      | 'updateState'
      | 'watchHostCredential'
      | 'withFetchingStatus'
    >
  ) {}

  fetch(signal: AbortSignal): Promise<ProviderRateLimits> {
    return fetchGrokUsageWithCredentialWatch(
      signal,
      (s) => this.host.watchHostCredential('grok', 'host', null, s),
      (configured) => void (this.authConfigured = configured)
    )
  }

  async runCycle(signal: AbortSignal, options?: { allowDisabled?: boolean }): Promise<void> {
    if (signal.aborted) {
      return
    }
    const allowDisabled = options?.allowDisabled === true
    if (!allowDisabled && !this.host.isProviderUsageEnabled('grok')) {
      const disabledSnapshot = providerDisabledUsageSnapshot('grok')
      if (this.host.currentState().grok !== disabledSnapshot) {
        this.host.updateState({ ...this.host.currentState(), grok: disabledSnapshot })
      }
      return
    }
    const grokProviderSignal = this.host.providerUsageAbortSignal('grok')
    const grokSignal = allowDisabled ? signal : AbortSignal.any([signal, grokProviderSignal])
    const previousState = this.host.currentState()
    this.host.updateState({
      ...previousState,
      grok: this.host.withFetchingStatus(previousState.grok, 'grok')
    })

    const grok = await this.fetch(grokSignal).catch((err): ProviderRateLimits => ({
      provider: 'grok',
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: err instanceof Error ? err.message : 'Unknown error',
      status: 'error'
    }))

    if (
      signal.aborted ||
      (!allowDisabled && (grokProviderSignal.aborted || !this.host.isProviderUsageEnabled('grok')))
    ) {
      return
    }

    this.host.trackWatchedProviderSettlement('grok', grok)
    this.host.updateState({
      ...this.host.currentState(),
      grok: this.host.applyStalePolicy(grok, previousState.grok)
    })
  }
}
