import type { ProviderRelayStop } from './provider-relay-detached-cap'

/** An ended relay nobody collects is dropped after this, so it never holds the daemon or its spool forever. */
const ENDED_RELAY_RETENTION_MS = 24 * 60 * 60 * 1000
/** One stopped at the detached cap still holds output no app has seen: kept a week (its file is capped). */
const CAP_STOPPED_RETENTION_MS = 7 * ENDED_RELAY_RETENTION_MS

type EndedRelay = { readonly live: boolean; readonly stoppedBy: ProviderRelayStop }

/** How long each ended relay is kept for an app to collect it; attaches don't extend it. */
export class ProviderRelayEndedRetention<Relay extends EndedRelay> {
  private readonly timers = new Map<Relay, ReturnType<typeof setTimeout>>()

  constructor(private readonly expire: (relay: Relay) => void) {}

  schedule(relay: Relay): void {
    const isCapStopped = relay.stoppedBy === 'cap' || relay.stoppedBy === 'cap-finished'
    this.arm(relay, isCapStopped ? CAP_STOPPED_RETENTION_MS : ENDED_RELAY_RETENTION_MS)
  }

  scheduleRetry(relay: Relay): void {
    this.arm(relay, ENDED_RELAY_RETENTION_MS)
  }

  private arm(relay: Relay, delayMs: number): void {
    if (relay.live || this.timers.has(relay)) {
      return
    }
    const timer = setTimeout(() => {
      this.timers.delete(relay)
      this.expire(relay)
    }, delayMs)
    timer.unref?.()
    this.timers.set(relay, timer)
  }

  clear(relay: Relay): void {
    clearTimeout(this.timers.get(relay))
    this.timers.delete(relay)
  }

  dispose(): void {
    this.timers.forEach((timer) => clearTimeout(timer))
    this.timers.clear()
  }
}
