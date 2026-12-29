import { createKeyedTrailingEdgeCoalescer } from '../client/events/keyed-trailing-edge-coalescer'

const PUBLICATION_RETRIES = 4

/** Lists whose pages changed but whose rows wait for a timer, so a loading page announces itself once. */
export class PendingBrowserMetadata {
  /** How often publishing each waiting list has failed. */
  private readonly failuresByList = new Map<string, number>()
  private readonly changes = createKeyedTrailingEdgeCoalescer((list) => this.publishNow(list), {
    flushMs: 50,
    maxWaitMs: 100
  })
  private closing = false

  constructor(private readonly publish: (list: string) => void) {}

  has(list: string): boolean {
    return this.failuresByList.has(list)
  }

  /** False while closing: the caller then publishes at once. */
  schedule(list: string): boolean {
    if (this.closing) {
      return false
    }
    this.failuresByList.set(list, 0)
    this.changes.schedule(list)
    return true
  }

  flush(list: string): void {
    this.changes.flush(list)
  }

  close(): void {
    // An RPC can still arrive while shutdown waits for the transport to stop.
    this.closing = true
    this.changes.flushAll()
  }

  cancel(list: string): void {
    this.failuresByList.delete(list)
    this.changes.cancel(list)
  }

  clear(): void {
    this.failuresByList.clear()
    this.changes.dispose()
  }

  private publishNow(list: string): void {
    const failures = this.failuresByList.get(list)
    if (failures === undefined) {
      return
    }
    this.failuresByList.delete(list)
    try {
      this.publish(list)
    } catch (error) {
      // The guest already received its acknowledgement. Retry the latest rows on the same timer.
      if (!this.closing && failures < PUBLICATION_RETRIES) {
        this.failuresByList.set(list, failures + 1)
        this.changes.schedule(list)
        return
      }
      console.warn('[browser-host-lease] metadata publication failed:', error)
    }
  }
}
