import { RateLimitServiceFullCycleApplication } from './service-full-cycle-application'
import {
  startMistralVibeUsageFetch,
  type MistralVibeUsageHost
} from './service-mistral-vibe-usage-fetch'

/** Fetches Mistral Vibe in parallel with each full cycle and publishes it once that cycle settles. */
export abstract class RateLimitServiceMistralVibeCycle extends RateLimitServiceFullCycleApplication {
  protected override async runFetchAllCycle(
    signal: AbortSignal,
    options?: { force?: boolean }
  ): Promise<void> {
    const task = startMistralVibeUsageFetch(
      this.mistralVibeUsageHost(options?.force === true),
      signal
    )
    try {
      await super.runFetchAllCycle(signal, options)
    } finally {
      if (signal.aborted) {
        task.abort()
      }
    }
    if (signal.aborted) {
      return
    }
    const settled = await task.promise
    if (signal.aborted) {
      task.abort()
      return
    }
    this.updateState({ ...this.state, mistralVibe: task.resolve(settled) })
  }

  private mistralVibeUsageHost(force: boolean): MistralVibeUsageHost {
    return {
      isEnabled: () => this.isProviderUsageEnabled('mistral-vibe'),
      providerSignal: () => this.providerUsageAbortSignal('mistral-vibe'),
      isHeld: (previous) => !force && this.shouldSkipAutomatedFetch('mistral-vibe', previous),
      getCurrent: () => this.state.mistralVibe,
      setCurrent: (mistralVibe) => this.updateState({ ...this.state, mistralVibe }),
      withFetchingStatus: (prev) => this.withFetchingStatus(prev, 'mistral-vibe'),
      applyStalePolicy: (fresh, prev) => this.applyStalePolicy(fresh, prev),
      trackFailureStreak: (reading) => this.trackActiveFailureStreak('mistral-vibe', reading)
    }
  }
}
