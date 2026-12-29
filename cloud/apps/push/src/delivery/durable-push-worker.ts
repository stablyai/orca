import type { PushDispatcher } from './push-dispatcher.js'
import type { DurablePushStore, QueuedPushDelivery } from './durable-push-store.js'
import { WORKER_DRAINS } from './push-worker-concurrency.js'

// Long enough for a database restart or failover, short enough that a lasting fault frees the drain.
export const SAVE_WINDOW_MS = 60_000
const SAVE_RETRY_MS = 200
const SAVE_RETRY_MAX_MS = 1000
// An idle gateway claims within its one-second poll, so waits this long mean delivery is behind.
export const LATE_CLAIM_MS = 10_000
// A held alert can become sendable when another instance finishes the one before it.
const HELD_TEXT_POLL_MS = 200
// Cloud Run kills the process ten seconds after asking it to stop.
const HELD_TEXT_STOP_MS = 2_000

// A delay means another attempt; without one the delivery is over.
type DeliveryResult = { retryAfterMs?: number; recipient?: string | undefined }

export class DurablePushWorker {
  private timer?: NodeJS.Timeout
  private heldTimer?: NodeJS.Timeout
  private readonly drains = new Set<Promise<void>>()
  private stopped = false
  private wakePending = false
  constructor(
    private readonly store: DurablePushStore,
    private readonly dispatcher: PushDispatcher,
    private readonly options: {
      now?: () => number
      onRetry?: () => void
      onLate?: () => void
    } = {}
  ) {}

  start(): void {
    if (this.timer) {
      return
    }
    this.stopped = false
    this.timer = setInterval(() => {
      void this.runDue().catch(warnWorkerFailed)
    }, 1000)
    this.timer.unref()
    this.heldTimer = setInterval(() => {
      if (this.store.holdsDueText()) {
        this.wake()
      }
    }, HELD_TEXT_POLL_MS)
    this.heldTimer.unref()
  }

  // One drain per wake keeps claims O(sends + drains); the poll restores full concurrency.
  wake(): void {
    if (!this.timer || this.stopped) {
      return
    }
    if (this.drains.size >= WORKER_DRAINS) {
      this.wakePending = true
      return
    }
    this.startDrain().catch(warnWorkerFailed)
  }

  async runDue(): Promise<void> {
    if (this.stopped) {
      return
    }
    const started = Array.from({ length: WORKER_DRAINS - this.drains.size }, () =>
      this.startDrain()
    )
    const active = Promise.allSettled(this.drains)
    const failure = (await Promise.allSettled(started)).find(
      (result) => result.status === 'rejected'
    )
    await active
    if (failure?.status === 'rejected') {
      throw failure.reason
    }
  }

  private startDrain(): Promise<void> {
    const drain: Promise<void> = this.drain().finally(() => {
      this.drains.delete(drain)
      // A committed enqueue can arrive after every drain has found an empty queue.
      if (this.wakePending) {
        this.wakePending = false
        this.wake()
      }
    })
    this.drains.add(drain)
    return drain
  }

  private async drain(): Promise<void> {
    for (let count = 0; count < 25 && !this.stopped; count++) {
      const queued = await this.store.claim(() => !this.stopped)
      if (!queued) {
        return
      }
      if (queued.waitedMs > LATE_CLAIM_MS) {
        this.options.onLate?.()
      }
      if ((this.options.now ?? Date.now)() >= queued.expiresAt) {
        await this.store.finish(queued)
        continue
      }
      const heartbeat = setInterval(() => {
        void this.store.renew(queued).catch(() => {})
      }, 10_000)
      heartbeat.unref()
      try {
        if (queued.attempts > 1) {
          this.options.onRetry?.()
        }
        await this.save(queued, await this.send(queued))
      } finally {
        clearInterval(heartbeat)
      }
    }
  }

  private async send(queued: QueuedPushDelivery): Promise<DeliveryResult> {
    try {
      const outcome = await this.dispatcher.sendOnce(queued, this.store)
      if (outcome.status === 'sent') {
        return { recipient: outcome.recipient }
      }
      if (outcome.status !== 'error' || !outcome.retryable) {
        return {}
      }
      const backoffMs = Math.min(30_000, 1000 * 2 ** Math.min(queued.attempts, 5))
      return { retryAfterMs: Math.max(outcome.retryAfterMs ?? 0, backoffMs) }
    } catch {
      return { retryAfterMs: 5000 }
    }
  }

  // The provider has already answered, so a failed write is written again under the same lease;
  // giving up instead would let the lease lapse and alert the phone twice. A lease another worker has
  // taken since makes the write a no-op.
  private async save(queued: QueuedPushDelivery, result: DeliveryResult): Promise<void> {
    const giveUpAt = performance.now() + SAVE_WINDOW_MS
    for (let attempt = 1; ; attempt++) {
      try {
        await this.store.finish(queued, result.retryAfterMs, result.recipient)
        return
      } catch (error) {
        if (performance.now() >= giveUpAt) {
          throw error
        }
        const delayMs = Math.min(SAVE_RETRY_MAX_MS, SAVE_RETRY_MS * attempt)
        await new Promise((resolve) => setTimeout(resolve, delayMs))
      }
    }
  }

  async stop(): Promise<void> {
    const giveUpAt = performance.now() + HELD_TEXT_STOP_MS
    while (this.timer && this.store.holdsDueText() && performance.now() < giveUpAt) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    this.stopped = true
    clearInterval(this.heldTimer)
    const drains = [...this.drains]
    const release = () => this.store.releaseTexts().catch(() => {})
    await release()
    this.wakePending = false
    if (this.timer) {
      clearInterval(this.timer)
    }
    this.timer = undefined
    // Again after each send, not after all: a retry can have been marked meanwhile, and one slow send
    // can outlast the shutdown.
    await Promise.allSettled(drains.map((drain) => drain.then(release, release)))
  }
}

function warnWorkerFailed(): void {
  console.warn(JSON.stringify({ event: 'orca_push_worker_failed' }))
}
