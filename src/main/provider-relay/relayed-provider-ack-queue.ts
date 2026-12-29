import { RELAY_ACK_CADENCE_MS } from './provider-relay-ack-batch'

type QueuedAck = { save: boolean; signal: AbortSignal; done: Promise<void>; finish: () => void }

/** One active barrier and one coalesced waiting ack, even across attachment changes. */
export class RelayedProviderAckQueue {
  private running = false
  private waiting: QueuedAck | null = null

  constructor(private readonly ackNow: (save: boolean, signal: AbortSignal) => Promise<void>) {}

  ack(save: boolean, signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
      return Promise.resolve()
    }
    if (this.waiting) {
      this.waiting.save ||= save
      return this.waiting.done
    }
    const { promise: done, resolve } = Promise.withResolvers<void>()
    const finish = () => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }
    const next = { save, signal, done, finish }
    const cancel = () => {
      if (this.waiting === next) {
        this.waiting = null
      }
      finish()
    }
    signal.addEventListener('abort', cancel, { once: true })
    this.waiting = next
    if (!this.running) {
      this.running = true
      queueMicrotask(() => void this.drain())
    }
    return done
  }

  private async drain(): Promise<void> {
    while (this.waiting) {
      const next = this.waiting
      this.waiting = null
      // Cancel settles the caller promptly. Leave the slot occupied until its barrier settles.
      await this.ackNow(next.save, next.signal)
      next.finish()
    }
    this.running = false
  }
}

export function scheduleOwnAck(run: () => void): () => void {
  const timer = setTimeout(run, RELAY_ACK_CADENCE_MS)
  timer.unref?.()
  return () => clearTimeout(timer)
}
