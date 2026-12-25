import type {
  AntigravityChatBilledMethod,
  ProviderRateLimits
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ActiveReadings } from './active-readings'
import type { ProviderUsageGate } from './provider-usage-gate'

/** Chats can bill a key or gcloud instead of the account whose plan the windows show. */
export class AntigravityChatBilling {
  private billedMethod: () => AntigravityChatBilledMethod | undefined = () => undefined
  private billed: { source: ProviderRateLimits; published: ProviderRateLimits } | null = null

  constructor(
    private readonly gate: ProviderUsageGate,
    private readonly readings: ActiveReadings,
    private readonly push: () => void
  ) {}

  /** Chats can bill a key or gcloud instead of the account whose plan the windows show. */
  follow(
    read: () => AntigravityChatBilledMethod | undefined,
    onChanged: (listener: () => void) => unknown
  ): void {
    this.billedMethod = read
    let published = read()
    // A save that keeps the billed source, or a host with usage off, has nothing new to show.
    onChanged(() => {
      const next = read()
      if (next !== published) {
        published = next
        if (this.gate.isEnabled('antigravity')) {
          this.push()
        }
      }
    })
  }

  /** The Antigravity reading clients get. While chats bill a key or gcloud it names that source
   *  and carries no plan windows, which chats don't spend. One object per reading, so
   *  republishing re-renders nothing. */
  published(): ProviderRateLimits | null {
    const source = this.readings.current.antigravity
    const method = this.billedMethod()
    // A provider whose usage is turned off stays off.
    if (!source || !method || !this.gate.isEnabled('antigravity')) {
      return source
    }
    const kept = this.billed
    if (kept?.source === source && kept.published.usageMetadata?.chatBilledMethod === method) {
      return kept.published
    }
    const published: ProviderRateLimits = {
      provider: 'antigravity',
      session: null,
      weekly: null,
      updatedAt: source.updatedAt,
      error: null,
      status: 'unavailable',
      // Which runtime answered still routes a WSL workspace to this reading.
      usageMetadata: {
        chatBilledMethod: method,
        readingAccount: source.usageMetadata?.readingAccount,
        authProvenance: source.usageMetadata?.authProvenance
      }
    }
    this.billed = { source, published }
    return published
  }
}
