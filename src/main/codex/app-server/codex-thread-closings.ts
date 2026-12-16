import {
  abortSignalReason,
  waitForPromiseWithSignal
} from '../../../shared/concurrency/abort-signal-reason'
import { sharedPromiseSettlementWaiters } from '../../../shared/concurrency/promise-settlement-waiters'
import { field } from './shared-servers/codex-shared-server-frames'

const THREAD_CLOSE_TIMEOUT_MS = 10_000

// A resumed chat can use a different server from the one that unsubscribed.
const pendingByThread = new Map<string, Set<Promise<boolean>>>()
const releasesByThread = new Map<string, Set<Promise<void>>>()
const unconfirmedByThread = new Map<string, Set<CodexThreadClosings>>()
const groupsByThread = new Map<string, Set<Set<string>>>()

function trackPending<T>(index: Map<string, Set<T>>, threadId: string, promise: T): () => void {
  const pending = index.get(threadId) ?? new Set<T>()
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
  private readonly finishByThread = new Map<string, (confirmed?: boolean) => void>()
  private readonly promiseByThread = new Map<string, Promise<boolean>>()
  private readonly unconfirmed = new Map<string, () => void>()
  private readonly groups = new Set<{ pending: Set<string>; forget: () => void }>()
  private disposed = false

  linkGroup(
    owners: readonly string[],
    targets: readonly string[],
    extra: readonly string[] = []
  ): void {
    const active = extra.filter((id) => this.finishByThread.has(id) || this.unconfirmed.has(id))
    const pending = new Set([...targets, ...active])
    const linked =
      this.disposed || !pending.size
        ? []
        : [...new Set(owners)].filter((id) => pending.size > 1 || !pending.has(id))
    if (linked.length === 0) {
      return
    }
    const forgets = linked.map((id) => trackPending(groupsByThread, id, pending))
    const entry = {
      pending,
      forget: () => {
        this.groups.delete(entry)
        forgets.forEach((f) => f())
      }
    }
    this.groups.add(entry)
  }

  async unsubscribe(
    threadId: string,
    request: () => Promise<unknown>,
    confirmUnload = false
  ): Promise<unknown> {
    if (this.disposed) {
      return request()
    }
    const pending = this.finishByThread.get(threadId)
    const finish = pending ?? this.begin(threadId)
    const closing = this.promiseByThread.get(threadId)
    try {
      const reply = await request()
      const status = field(reply, 'status')
      if (status === 'notLoaded') {
        this.closed(threadId)
      } else if (status === 'notSubscribed' && !pending) {
        finish(false)
      }
      if (confirmUnload && closing && !(await closing)) {
        throw new Error(`codex thread ${threadId} unload was not confirmed`)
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
    this.unconfirmed.get(threadId)?.()
    this.unconfirmed.delete(threadId)
    for (const entry of this.groups) {
      entry.pending.delete(threadId)
      if (entry.pending.size === 0) {
        entry.forget()
      }
    }
    this.finishByThread.get(threadId)?.(true)
  }

  dispose(): void {
    this.disposed = true
    for (const finish of this.finishByThread.values()) {
      finish()
    }
    for (const forget of this.unconfirmed.values()) {
      forget()
    }
    this.unconfirmed.clear()
    this.groups.forEach((entry) => entry.forget())
  }

  private begin(threadId: string): (confirmed?: boolean) => void {
    let resolve!: (confirmed: boolean) => void
    const promise = new Promise<boolean>((done) => {
      resolve = done
    })
    const forget = trackPending(pendingByThread, threadId, promise)

    const finish = (confirmed?: boolean): void => {
      if (this.finishByThread.get(threadId) !== finish) {
        return
      }
      clearTimeout(timer)
      this.finishByThread.delete(threadId)
      this.promiseByThread.delete(threadId)
      forget()
      if (confirmed === true) {
        this.unconfirmed.get(threadId)?.()
        this.unconfirmed.delete(threadId)
      } else if (!this.disposed && !this.unconfirmed.has(threadId)) {
        this.unconfirmed.set(threadId, trackPending(unconfirmedByThread, threadId, this))
      }
      resolve(confirmed === true)
    }
    // Older servers or failed unloads may never emit thread/closed.
    const timer = setTimeout(finish, THREAD_CLOSE_TIMEOUT_MS)
    timer.unref()
    this.finishByThread.set(threadId, finish)
    this.promiseByThread.set(threadId, promise)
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

/** True only when every unload finished via thread/closed, notLoaded, or server exit. */
export async function waitForConfirmedCodexThreadUnload(
  threadId: string,
  signal?: AbortSignal
): Promise<boolean> {
  for (;;) {
    const groups = groupsByThread.get(threadId)
    const scope = new Set([threadId, ...Array.from(groups ?? [], (g) => [...g]).flat()])
    const pending = [...scope].flatMap((id) => [...(pendingByThread.get(id) ?? [])])
    if (pending.length === 0) {
      return !groups && [...scope].every((id) => !unconfirmedByThread.has(id))
    }
    if (!(await waitForPromiseWithSignal(Promise.all(pending), signal)).every(Boolean)) {
      return false
    }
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
  const wait = (pending: Set<Promise<unknown>> | undefined) =>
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
