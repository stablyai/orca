import type { AccountUsageUpdate } from '../../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'

export type UsageChangeListener = (updates: readonly AccountUsageUpdate[]) => void

/** Buffers rate-limit usage listeners registered before account services are attached. */
export class RuntimeUsageListeners {
  private readonly listeners = new Set<UsageChangeListener>()
  private detach: (() => void) | null = null

  attach(rateLimits: Pick<RateLimitService, 'onUsageChange'>): void {
    this.detach?.()
    this.detach = rateLimits.onUsageChange((updates) => {
      for (const listener of this.listeners) {
        listener(updates)
      }
    })
  }

  subscribe(listener: UsageChangeListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
}
