import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { CodexRefillHolds } from './codex-refill-holds'
import { confirmedCodexReset } from '../../codex/structured/catalog/codex-refill-events'
import {
  codexReadingOwners,
  discardCodexProbe
} from '../providers/codex/codex-rate-limit-window-mapper'

// Only the newest request may supply windows. A late throttle can extend the same login's hold.
export class CodexReadingOrder {
  readonly holds = new CodexRefillHolds()
  private sequence = 0
  private latest = 0
  private active?: string
  private readonly deadlines = new Map<string, number>()

  constructor(
    private readonly generation: () => number,
    private readonly defer: (retryAtMs: number) => void
  ) {}

  start() {
    return { order: ++this.sequence, startedAt: Date.now() }
  }

  held(source: string, login?: string): boolean {
    return (this.deadlines.get(login ?? source) ?? 0) > Date.now()
  }

  accept(
    { order, startedAt }: { order: number; startedAt: number },
    source: string,
    fresh: ProviderRateLimits,
    generation: number
  ): ProviderRateLimits | undefined {
    const login = codexReadingOwners.get(fresh)
    const key = login ?? source
    const current = generation === this.generation()
    const now = Date.now()
    const reset = login ? confirmedCodexReset(login, now) : undefined
    const outdated = order < this.latest || (reset !== undefined && startedAt < reset.at)
    const publish = current && !outdated
    for (const [id, deadline] of this.deadlines) {
      if (deadline <= now) {
        this.deadlines.delete(id)
      }
    }
    // A verified throttle can arrive before or after the newer generation publishes.
    const retryAt = Math.max(fresh.usageMetadata?.retryAtMs ?? 0, this.holds.deadline(fresh))
    const prior = this.deadlines.get(key) ?? 0
    const extended = (current || !!login) && retryAt > Math.max(now, prior)
    if (extended) {
      this.deadlines.set(key, retryAt)
    }
    const until = this.deadlines.get(key)
    if (!publish) {
      if (extended && this.active === key) {
        this.defer(retryAt)
      }
      return
    }
    this.latest = order
    this.active = key
    return until ? deferCodexReading(fresh, until) : fresh
  }
}

export function deferCodexReading(
  current: ProviderRateLimits,
  retryAtMs: number
): ProviderRateLimits {
  discardCodexProbe(current)
  return { ...current, usageMetadata: { ...current.usageMetadata, retryAtMs } }
}
