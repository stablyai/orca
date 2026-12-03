import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { field } from './shared-servers/codex-shared-server-frames'

const THREAD_CLOSE_TIMEOUT_MS = 10_000

// A resumed chat can use a different server from the one that unsubscribed.
const pendingByThread = new Map<string, Set<Promise<void>>>()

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
    const pending = pendingByThread.get(threadId) ?? new Set<Promise<void>>()
    pending.add(promise)
    pendingByThread.set(threadId, pending)

    const finish = (): void => {
      if (this.finishByThread.get(threadId) !== finish) {
        return
      }
      clearTimeout(timer)
      this.finishByThread.delete(threadId)
      pending.delete(promise)
      if (pending.size === 0) {
        pendingByThread.delete(threadId)
      }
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
