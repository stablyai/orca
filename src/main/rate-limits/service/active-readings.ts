import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { formatLocalDay } from '../../usage/reporting/range-query/usage-calendar-range'
import {
  API_SPEND_PROVIDERS,
  API_SPEND_SLOTS,
  isSameApiSpend,
  readApiSpend,
  type ApiSpendProvider
} from './api-spend'
import { MuseWeeklyExpiry, withoutExpiredMuseWeekly } from './service-muse-usage-fetch'
import type { InternalRateLimitState } from './service-types'
import type { UsageReadingHistory } from './usage-reading-history'

/** The reading shown for each provider's selected account. */
export class ActiveReadings {
  current: InternalRateLimitState = {
    claude: null,
    codex: null,
    gemini: null,
    opencodeGo: null,
    kimi: null,
    minimax: null,
    grok: null,
    antigravity: null,
    cursor: null,
    copilot: null,
    zcode: null,
    muse: null,
    deepseek: null,
    mistralVibe: null
  }
  private readonly museWeeklyExpiry = new MuseWeeklyExpiry()
  private applyingApiSpend = false

  constructor(
    private readonly history: Pick<UsageReadingHistory, 'recordChanges'>,
    private readonly push: () => void,
    private readonly fetchRuntime: (provider: ApiSpendProvider) => 'host' | 'wsl' | undefined,
    private readonly onZcodeChange: (reading: ProviderRateLimits | null) => void
  ) {}

  // Why here: every active-slot write passes through, so inactive-account readings never start a read.
  update(next: InternalRateLimitState): void {
    const refresh: ApiSpendProvider[] = []
    this.apply(this.applyingApiSpend ? next : this.withApiSpendSlots(next, refresh))
    for (const provider of refresh) {
      void this.refreshApiSpend(provider)
    }
    this.watchMuseExpiry()
  }

  set<K extends keyof InternalRateLimitState>(slot: K, reading: InternalRateLimitState[K]): void {
    this.update({ ...this.current, [slot]: reading })
  }

  /** Replaces a reading its caller records and publishes itself. */
  replace(provider: 'claude', reading: ProviderRateLimits): void {
    this.current = { ...this.current, [provider]: reading }
  }

  watchMuseExpiry(): void {
    this.museWeeklyExpiry.watch(this.current.muse, () =>
      this.update({ ...this.current, muse: withoutExpiredMuseWeekly(this.current.muse) })
    )
  }

  stopMuseExpiry(): void {
    this.museWeeklyExpiry.stop()
  }

  private apply(next: InternalRateLimitState): void {
    const previous = this.current
    this.current = next
    if (previous.zcode !== next.zcode) {
      this.onZcodeChange(next.zcode)
    }
    this.push()
    this.history.recordChanges(previous, next)
  }

  /** API-key slots keep today's last spend while a fresh read runs; every other reading drops it. */
  private withApiSpendSlots(
    next: InternalRateLimitState,
    refresh: ApiSpendProvider[]
  ): InternalRateLimitState {
    let result = next
    for (const provider of API_SPEND_PROVIDERS) {
      const key = API_SPEND_SLOTS[provider]
      const slot = next[key]
      if (!slot || slot === this.current[key]) {
        continue
      }
      let settled: ProviderRateLimits
      if (this.isApiSpendReading(provider, slot)) {
        refresh.push(provider)
        // A restored reading brings its own saved spend; the slot it replaces has none.
        const prior = this.current[key]?.apiSpend ?? slot.apiSpend
        settled = { ...slot, apiSpend: prior?.day === formatLocalDay(new Date()) ? prior : null }
      } else if (slot.apiSpend !== undefined) {
        const { apiSpend: _dropped, ...rest } = slot
        settled = rest
      } else {
        continue
      }
      result = { ...result, [key]: settled }
    }
    return result
  }

  private isApiSpendReading(provider: ApiSpendProvider, slot: ProviderRateLimits): boolean {
    // A WSL login's logs live in the distro, which this host's usage stores don't scan.
    return Boolean(slot.usageMetadata?.apiKeyBilling) && this.fetchRuntime(provider) !== 'wsl'
  }

  private async refreshApiSpend(provider: ApiSpendProvider): Promise<void> {
    const key = API_SPEND_SLOTS[provider]
    const before = this.current[key]
    if (!before || !this.isApiSpendReading(provider, before)) {
      return
    }
    const read = await readApiSpend(provider)
    const current = this.current[key]
    // An unknown read keeps the last spend, unless that spend is from an earlier day.
    const apiSpend =
      read === undefined && current?.apiSpend && current.apiSpend.day !== formatLocalDay(new Date())
        ? null
        : read
    // Unknown (a failed or slow read) keeps the last spend; the slot may also have left API-key billing.
    if (
      apiSpend === undefined ||
      !current ||
      !this.isApiSpendReading(provider, current) ||
      isSameApiSpend(current.apiSpend, apiSpend)
    ) {
      return
    }
    this.applyingApiSpend = true
    try {
      this.update({ ...this.current, [key]: { ...current, apiSpend } })
    } finally {
      this.applyingApiSpend = false
    }
  }
}
