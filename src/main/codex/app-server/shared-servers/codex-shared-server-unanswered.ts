import { CodexAppServerTimeoutError } from '../codex-app-server-request-error'
import { providerRelayQuitting } from '../../../provider-relay/app-provider-relays'
import { armReadingDeadline, CODEX_SHARED_SERVER_HUNG_MS } from './codex-shared-server-hang-watch'
import { reportCodexSharedServerProblem } from '../codex-server-launch-telemetry'
import { codexSharedServerProblemFacts } from './codex-shared-server-problem-facts'
import type { CodexSharedServer } from './codex-shared-server'

type UnansweredWatch = {
  readonly threadId: string | null
  readonly cancel: () => void
}

/** Retires a shared server whose open or turn/start went unanswered, unless already closed or
 *  handed off to its daemon for quit. */
export function retireUnansweredCodexServer(
  server: CodexSharedServer,
  method: string,
  readerPaused: boolean
): void {
  if (
    server.closed ||
    providerRelayQuitting() ||
    server.keep.isHandedOff ||
    server.keep.toDaemon ||
    [...server.leases].some((lease) => lease.handedOff)
  ) {
    return
  }
  server.draining = true
  server.unanswered.dispose()
  console.warn(
    `[codex-shared-server] pid ${server.pid ?? '?'} left ${method} unanswered for ${CODEX_SHARED_SERVER_HUNG_MS} ms; retiring it`
  )
  reportCodexSharedServerProblem(
    'hang_retired',
    codexSharedServerProblemFacts(
      server,
      method === 'turn/start' ? 'turn_start_unanswered' : 'open_unanswered',
      { readerPaused }
    )
  )
  void server.physicalConnection?.close()
}

/** Bounds thread opens and turn/starts on a shared server: any reply or same-thread frame (for a
 *  turn/start) ends the watch; a silent request retires the whole server through its owner. */
export class CodexSharedServerUnanswered {
  private readonly watches = new Set<UnansweredWatch>()
  private readonly byThread = new Map<string, Set<UnansweredWatch>>()
  private disposed = false

  constructor(
    private readonly onUnanswered: (method: string, readerPaused: boolean) => void,
    private readonly pausedMs: () => number
  ) {}

  get hasThreadWatches(): boolean {
    return this.byThread.size > 0
  }

  watching(threadId: string): boolean {
    return this.byThread.has(threadId)
  }

  watch(method: string, threadId: string | null, request: Promise<unknown>): void {
    if (this.disposed) {
      return
    }
    const entry: UnansweredWatch = {
      threadId,
      cancel: armReadingDeadline(CODEX_SHARED_SERVER_HUNG_MS, this.pausedMs, (readerPaused) => {
        if (!this.drop(entry)) {
          return
        }
        this.onUnanswered(method, readerPaused)
      })
    }
    this.watches.add(entry)
    if (threadId !== null) {
      let bucket = this.byThread.get(threadId)
      if (!bucket) {
        bucket = new Set()
        this.byThread.set(threadId, bucket)
      }
      bucket.add(entry)
    }
    const clear = (): void => {
      this.drop(entry)
    }
    request.then(clear, (error: unknown) => {
      // The transport's 120 s ceiling frees the dispatcher waiter; it is not an answer from Codex.
      if (!(error instanceof CodexAppServerTimeoutError)) {
        this.drop(entry)
      }
    })
  }

  heard(threadId: string): void {
    const bucket = this.byThread.get(threadId)
    if (!bucket) {
      return
    }
    this.byThread.delete(threadId)
    for (const entry of bucket) {
      entry.cancel()
      this.watches.delete(entry)
    }
  }

  dispose(): void {
    this.disposed = true
    for (const entry of this.watches) {
      entry.cancel()
    }
    this.watches.clear()
    this.byThread.clear()
  }

  private drop(entry: UnansweredWatch): boolean {
    if (!this.watches.delete(entry)) {
      return false
    }
    entry.cancel()
    if (entry.threadId !== null) {
      const bucket = this.byThread.get(entry.threadId)
      if (bucket) {
        bucket.delete(entry)
        if (bucket.size === 0) {
          this.byThread.delete(entry.threadId)
        }
      }
    }
    return true
  }
}
