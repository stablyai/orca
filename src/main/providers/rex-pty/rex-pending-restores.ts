import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../shared/concurrency/abort-signal-reason'

import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'

type Pending = { tail: Buffer; nonce: bigint; continuation: Buffer }

/** A renderer that never activates its restored view must not retain a snapshot tail forever. */
export class RexPendingRestores {
  private readonly entries = new Map<
    string,
    {
      value: Pending
      timer: ReturnType<typeof setTimeout>
      settled: Promise<boolean>
      release: (canRecapture: boolean) => void
    }
  >()
  private readonly attaching = new Map<string, { semaphore: PrioritySemaphore; users: number }>()

  constructor(private readonly timeoutMs = 15_000) {}

  has(id: string): boolean {
    return this.entries.has(id)
  }
  get(id: string): Pending | undefined {
    return this.entries.get(id)?.value
  }

  wait(id: string, signal?: AbortSignal): Promise<boolean> {
    return waitForPromiseWithSignal(this.entries.get(id)?.settled ?? Promise.resolve(true), signal)
  }

  async serializeAttach<T>(
    id: string,
    signal: AbortSignal | undefined,
    capture: () => Promise<T>
  ): Promise<T> {
    throwIfSignalAborted(signal)
    let queue = this.attaching.get(id)
    if (!queue) {
      queue = { semaphore: new PrioritySemaphore(1), users: 0 }
      this.attaching.set(id, queue)
    }
    if (queue.users >= 2) {
      throw new Error('Rex attach queue full')
    }
    queue.users++
    let release: (() => void) | undefined
    try {
      release = await queue.semaphore.acquire(0, signal)
      // Main adoption and renderer attachment need distinct snapshots, never the same tail.
      throwIfSignalAborted(signal)
      if (!(await this.wait(id, signal))) {
        throw new Error('Rex previous restore was not activated')
      }
      throwIfSignalAborted(signal)
      return await capture()
    } finally {
      queue.users--
      release?.()
      if (!queue.users) {
        this.attaching.delete(id)
      }
    }
  }

  set(id: string, value: Pending, expire: () => void): void {
    this.delete(id)
    const { promise: settled, resolve: release } = Promise.withResolvers<boolean>()
    const timer = setTimeout(() => {
      this.delete(id)
      expire()
    }, this.timeoutMs)
    timer.unref?.()
    this.entries.set(id, { value, timer, settled, release })
  }

  /** An explicitly abandoned snapshot can be replaced by a queued reader. */
  releaseForRecapture(id: string): void {
    this.delete(id, true)
  }

  delete(id: string, canRecapture = false): void {
    const previous = this.entries.get(id)
    if (previous) {
      clearTimeout(previous.timer)
      this.entries.delete(id)
      previous.release(canRecapture)
    }
  }
}
