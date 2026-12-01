/**
 * One ack runs with at most one waiting behind it. Later asks join the waiting ack, which reads
 * the output's state only when it runs.
 */
export class RelayedProviderAckQueue {
  private running: Promise<void> = Promise.resolve()
  private waiting: { save: boolean; done: Promise<void> } | null = null

  constructor(private readonly ackNow: (save: boolean, signal: AbortSignal) => Promise<void>) {}

  reset(): void {
    this.waiting = null
    this.running = Promise.resolve()
  }

  ack(save: boolean, signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
      return Promise.resolve()
    }
    if (this.waiting) {
      this.waiting.save ||= save
      return this.waiting.done
    }
    const next = { save, done: Promise.resolve() }
    next.done = this.running.then(() => {
      if (this.waiting === next) {
        this.waiting = null
      }
      return signal.aborted ? undefined : this.ackNow(next.save, signal)
    })
    this.waiting = next
    this.running = next.done
    return next.done
  }
}
import { RELAY_ACK_CADENCE_MS } from './provider-relay-ack-batch'

export function scheduleOwnAck(run: () => void): () => void {
  const timer = setTimeout(run, RELAY_ACK_CADENCE_MS)
  timer.unref?.()
  return () => clearTimeout(timer)
}
