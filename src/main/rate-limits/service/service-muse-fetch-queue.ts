import type { RateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { RateLimitServiceFetchQueue } from './service-fetch-queue'

export abstract class RateLimitServiceMuseFetchQueue extends RateLimitServiceFetchQueue {
  protected async fetchMuseOnly(options?: {
    force?: boolean
    allowProbe?: boolean
  }): Promise<void> {
    const allowProbe = options?.allowProbe === true
    if (this.isFetching) {
      if (options?.force) {
        this.museOnlyFetchQueued = {
          allowProbe:
            Boolean(this.museOnlyFetchQueued && this.museOnlyFetchQueued.allowProbe) || allowProbe
        }
        return this.waitForFetchIdle()
      }
      return
    }
    return this.runFetchQueue((signal) =>
      this.runFetchMuseOnlyCycle(signal, { force: options?.force ?? false, allowProbe })
    )
  }

  async refreshMuse(options?: { allowProbe?: boolean }): Promise<RateLimitState> {
    await this.fetchMuseOnly({ force: true, allowProbe: options?.allowProbe === true })
    return this.getState()
  }
}
