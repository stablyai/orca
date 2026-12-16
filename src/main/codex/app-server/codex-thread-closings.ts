import {
  abortSignalReason,
  waitForPromiseWithSignal
} from '../../../shared/concurrency/abort-signal-reason'
import { sharedPromiseSettlementWaiters } from '../../../shared/concurrency/promise-settlement-waiters'
import { field } from './shared-servers/codex-shared-server-frames'

const THREAD_CLOSE_TIMEOUT_MS = 10_000

// A resumed chat can use a different server from the one that unsubscribed.
const pendingByThread = new Map<string, Set<Promise<void>>>()
const releasesByThread = new Map<string, Set<Promise<void>>>()

function trackPending(
  index: Map<string, Set<Promise<void>>>,
  threadId: string,
  promise: Promise<void>
): () => void {
  const pending = index.get(threadId) ?? new Set<Promise<void>>()
  pending.add(promise)
  index.set(threadId, pending)
  return () => {
    pending.delete(promise)
    if (pending.size === 0) {
      index.delete(threadId)
    }
  }
}

export function trackCodexLeaseRelease(threadIds: string[], released: Promise<void>): () => void {
  const remove = threadIds.map((threadId) => trackPending(releasesByThread, threadId, released))
  return () => {
    for (const forget of remove) {
      forget()
    }
  }
}

export class CodexThreadClosings {
  private readonly finishByThread = new Map<string, () => void>()

  async unsubscribe(threadId: string, request: () => Promise<unknown>): Promise<unknown> {
    const pending = this.finishByThread.get(threadId)
    const finish = pending ?? this.begin(threadId)
    try {
      const reply = await request()
      const status = field(reply, 'status')
      if (status === 'notLoaded' || (status === 'notSubscribed' && !pending)) {
        finish()
      }
      return reply
    } catch (error) {
      if (!pending) {
        finish()
      }
      throw error
    }
  }

  closed(threadId: string): void {
    this.finishByThread.get(threadId)?.()
  }

  dispose(): void {
    for (const finish of this.finishByThread.values()) {
      finish()
    }
  }

  private begin(threadId: string): () => void {
    let resolve!: () => void
    const promise = new Promise<void>((done) => {
      resolve = done
    })
    const forget = trackPending(pendingByThread, threadId, promise)

    const finish = (): void => {
      if (this.finishByThread.get(threadId) !== finish) {
        return
      }
      clearTimeout(timer)
      this.finishByThread.delete(threadId)
      forget()
      resolve()
    }
    // Older servers or failed unloads may never emit thread/closed.
    const timer = setTimeout(finish, THREAD_CLOSE_TIMEOUT_MS)
    timer.unref()
    this.finishByThread.set(threadId, finish)
    return finish
  }
}

export async function waitForCodexThreadClosings(
  threadId: string,
  signal?: AbortSignal
): Promise<void> {
  const pending = pendingByThread.get(threadId)
  if (pending) {
    await waitForPromiseWithSignal(Promise.all(pending), signal)
  }
}

/** A writer can still be in lease cleanup, or unloading after unsubscribe answered. */
export async function waitForCodexWriterRelease(
  threadId: string,
  signal?: AbortSignal
): Promise<void> {
  const releases = releasesByThread.get(threadId)
  if (!releases && !pendingByThread.has(threadId)) {
    return
  }
  let timeout: Error | undefined
  const deadline = performance.now() + THREAD_CLOSE_TIMEOUT_MS
  const wait = (pending: Set<Promise<void>> | undefined) =>
    Promise.all(
      Array.from(pending ?? [], (promise) =>
        sharedPromiseSettlementWaiters(promise).wait({
          signal,
          timeoutMs: deadline - performance.now(),
          createAbortError: signal ? () => abortSignalReason(signal) : undefined,
          createTimeoutError: () => {
            timeout ??= new Error('Codex thread writer release timed out')
            return timeout
          }
        })
      )
    )
  try {
    await wait(releases)
    await wait(pendingByThread.get(threadId))
  } catch (error) {
    if (!timeout || error !== timeout) {
      throw error
    }
  }
}
