import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import {
  AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS,
  type AutomaticAccountSwitchProvider
} from '../../../../shared/settings/host-owned-settings'

const FIRST_RETRY_MS = 15_000
const MAX_RETRY_MS = 5 * 60_000

/** Journal cuts and cancellations are durable. This only paces work on an unchanged provider. */
export class AutomaticSwitchRetries {
  private readonly reads = new Map<AutomaticAccountSwitchProvider, () => void>()
  private wakeTimer?: ReturnType<typeof setTimeout>
  private readonly seenCuts = new Map<string, string>()
  private needsDiscovery = false
  private readonly attempts = new Map<
    AutomaticAccountSwitchProvider,
    { through: number; resetAt: number; delay: number; retryAt: number; dirty: boolean }
  >()

  evidenceChanged(provider: AutomaticAccountSwitchProvider): boolean {
    const attempt = this.attempts.get(provider)
    if (!attempt || attempt.dirty) {
      return false
    }
    attempt.dirty = true
    return true
  }

  clear(provider?: AutomaticAccountSwitchProvider): void {
    if (provider) {
      this.attempts.delete(provider)
      this.reads.get(provider)?.()
      return
    }
    clearTimeout(this.wakeTimer)
    this.seenCuts.clear()
    this.attempts.clear()
    this.cancelReads()
  }

  cancelReads(): void {
    this.reads.forEach((abort) => abort())
  }

  async track(
    provider: AutomaticAccountSwitchProvider,
    guard: { signal: AbortSignal; abort: () => void; end: () => void },
    read: (signal: AbortSignal) => Promise<void>
  ): Promise<void> {
    this.reads.set(provider, guard.abort)
    try {
      await read(guard.signal)
    } finally {
      if (this.reads.get(provider) === guard.abort) {
        this.reads.delete(provider)
      }
      guard.end()
    }
  }

  noteCut(
    id: string,
    cut: HostUsageLimitCut | null,
    host: UsageLimitContinueDeps['host'],
    tick: () => Promise<void>
  ): void {
    const auto = host.usageLimitAutoContinue
    const record = host.store.getRecord(id)
    const provider = AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS.find((entry) => entry === record?.provider)
    if (
      provider &&
      cut?.chain === 0 &&
      auto?.refreshSwitchUsage &&
      (cut.turnEndedAt ?? 0) > (auto.automaticSwitchAfter?.(provider) ?? Infinity) &&
      this.seenCuts.get(id) !== cut.turnItemId
    ) {
      this.seenCuts.set(id, cut.turnItemId)
      this.needsDiscovery = true
      this.wake(tick)
    }
  }

  forgetCut(id: string): void {
    this.seenCuts.delete(id)
  }

  takeDiscovery(): boolean {
    const discover = this.needsDiscovery
    this.needsDiscovery = false
    return discover
  }

  wake(tick: () => Promise<void>): void {
    if (!this.wakeTimer) {
      this.wakeTimer = setTimeout(() => {
        this.wakeTimer = undefined
        void tick()
      }, 250)
      this.wakeTimer.unref?.()
    }
  }

  begin(provider: AutomaticAccountSwitchProvider, now: number, through: number, resetAt: number) {
    const previous = this.attempts.get(provider)
    const retryRead = !previous || now >= previous.retryAt || now >= previous.resetAt
    if (!retryRead && !previous.dirty && through <= previous.through) {
      return null
    }
    if (!retryRead) {
      previous.dirty = false
      previous.through = Math.max(through, previous.through)
      previous.resetAt = Math.min(resetAt, previous.resetAt)
      return { read: false }
    }
    const delay = Math.min(MAX_RETRY_MS, (previous?.delay ?? FIRST_RETRY_MS / 2) * 2)
    this.attempts.set(provider, { through, resetAt, delay, retryAt: now + delay, dirty: false })
    return { read: !this.reads.has(provider) }
  }
}
