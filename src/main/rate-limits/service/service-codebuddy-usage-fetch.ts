import { RateLimitServiceFullCycleApplication } from './service-full-cycle-application'
import {
  settleSiblingProviderFetch,
  settleSiblingProviderResult
} from './service-sibling-provider-result'

export abstract class RateLimitServiceCodeBuddyCycle extends RateLimitServiceFullCycleApplication {
  protected override async runFetchAllCycle(
    signal: AbortSignal,
    options?: { force?: boolean }
  ): Promise<void> {
    const retryAt = this.state.codebuddy?.usageMetadata?.retryAtMs ?? 0
    if (
      !this.isProviderUsageEnabled('codebuddy') ||
      signal.aborted ||
      (!options?.force && Date.now() < retryAt)
    ) {
      return super.runFetchAllCycle(signal, options)
    }
    const cycle = new AbortController()
    const codeBuddySignal = AbortSignal.any([
      signal,
      this.providerUsageAbortSignal('codebuddy'),
      cycle.signal
    ])
    // Don't display the old account's balance during revalidation.
    if (this.state.codebuddy?.creditBalance) {
      this.updateState({ ...this.state, codebuddy: this.withFetchingStatus(null, 'codebuddy') })
    }
    const task = settleSiblingProviderFetch(
      import('../providers/codebuddy/codebuddy-cn-fetcher').then(({ fetchCodeBuddyCnUsage }) =>
        fetchCodeBuddyCnUsage(this.readCodeBuddyLaunchOverride, codeBuddySignal)
      )
    )
    try {
      await super.runFetchAllCycle(signal, options)
      const result = await task
      if (!codeBuddySignal.aborted && this.isProviderUsageEnabled('codebuddy')) {
        const codebuddy = settleSiblingProviderResult('codebuddy', result)
        this.trackActiveFailureStreak('codebuddy', codebuddy)
        this.updateState({ ...this.state, codebuddy })
      }
    } finally {
      cycle.abort()
      await task
    }
  }
}
