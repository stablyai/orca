import type { AutomaticAccountSwitchProvider } from '../../../../shared/settings/host-owned-settings'

const FIRST_RETRY_MS = 15_000
const MAX_RETRY_MS = 5 * 60_000

/** Journal cuts and cancellations are durable. This only paces work on an unchanged provider. */
export class AutomaticSwitchRetries {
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
    } else {
      clearTimeout(this.wakeTimer)
      this.wakeTimer = undefined
      this.seenCuts.clear()
      this.needsDiscovery = false
      this.attempts.clear()
    }
  }

  noteCut(id: string, turnItemId: string, tick: () => Promise<void>): void {
    if (this.seenCuts.get(id) !== turnItemId) {
      this.seenCuts.set(id, turnItemId)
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
    return { read: true }
  }
}
