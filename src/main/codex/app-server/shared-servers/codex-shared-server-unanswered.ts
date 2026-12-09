import { CodexAppServerTimeoutError } from '../codex-app-server-request-error'
import { providerRelayQuitting } from '../../../provider-relay/app-provider-relays'
import { CODEX_SHARED_SERVER_HUNG_MS } from './codex-shared-server-hang-watch'
import { reportCodexSharedServerProblem } from '../codex-server-launch-telemetry'

type UnansweredWatch = {
  readonly threadId: string | null
  readonly timer: ReturnType<typeof setTimeout>
}

export type UnansweredServerTarget = {
  readonly pid: number | undefined
  readonly closed: boolean
  draining: boolean
  readonly keep: { readonly isHandedOff: boolean; readonly toDaemon: boolean }
  readonly leases: ReadonlySet<{ readonly handedOff: boolean }>
  readonly physicalConnection: { close: () => Promise<boolean> } | null
  readonly unanswered: CodexSharedServerUnanswered
}

/** Retires a shared server whose open or turn/start went unanswered, unless already closed or
 *  handed off to its daemon for quit. */
export function retireUnansweredCodexServer(server: UnansweredServerTarget, method: string): void {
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
  reportCodexSharedServerProblem('hang_retired')
  void server.physicalConnection?.close()
}

/** Bounds thread opens and turn/starts on a shared server: any reply or same-thread frame (for a
 *  turn/start) ends the watch; a silent request retires the whole server through its owner. */
export class CodexSharedServerUnanswered {
  private readonly watches = new Set<UnansweredWatch>()
  private readonly byThread = new Map<string, Set<UnansweredWatch>>()
  private disposed = false

  constructor(private readonly onUnanswered: (method: string) => void) {}

  get hasThreadWatches(): boolean {
    return this.byThread.size > 0
  }

  watch(method: string, threadId: string | null, request: Promise<unknown>): void {
    if (this.disposed) {
      return
    }
    const entry: UnansweredWatch = {
      threadId,
      timer: setTimeout(() => {
        if (!this.drop(entry)) {
          return
        }
        this.onUnanswered(method)
      }, CODEX_SHARED_SERVER_HUNG_MS)
    }
    entry.timer.unref?.()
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
      clearTimeout(entry.timer)
      this.watches.delete(entry)
    }
  }

  dispose(): void {
    this.disposed = true
    for (const entry of this.watches) {
      clearTimeout(entry.timer)
    }
    this.watches.clear()
    this.byThread.clear()
  }

  private drop(entry: UnansweredWatch): boolean {
    if (!this.watches.delete(entry)) {
      return false
    }
    clearTimeout(entry.timer)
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
