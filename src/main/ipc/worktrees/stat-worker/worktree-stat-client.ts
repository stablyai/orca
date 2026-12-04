import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import { LazyWorkerThreadHost } from '../../../worker-threads/lazy-worker-thread-host'
import type { WorkerThreadFactory } from '../../../worker-threads/worker-thread-transport'
import type {
  WorktreeStatQuery,
  WorktreeStatRequest,
  WorktreeStatResponse,
  WorktreeStatResult
} from './worktree-stat-protocol'

const WORKTREE_STAT_TIMEOUT_MS = 30_000
const MAX_QUEUED_READS = 2048
export const WORKTREE_STAT_RETRY_MS = 2_000

type PendingRead = {
  resolve: (response: WorktreeStatResponse) => void
  reject: (error: Error) => void
}

class WorktreeStatClient {
  private nextId = 0
  private readonly reads = new PrioritySemaphore(8)
  private readonly pending = new Map<number, PendingRead>()
  private readonly host: LazyWorkerThreadHost<WorktreeStatResponse>

  constructor(factory: WorkerThreadFactory) {
    this.host = new LazyWorkerThreadHost({
      factory,
      idleTeardownMs: 10 * 60_000,
      onMessage: (response) => this.pending.get(response.id)?.resolve(response),
      onExit: (code) => this.disconnect(new Error(`Worktree stat worker exited with code ${code}`)),
      onError: (error) => this.disconnect(error),
      isIdle: () => this.pending.size === 0,
      onUnavailable: (error) => console.warn('[worktree-stat] Worker unavailable:', error)
    })
  }

  private disconnect(error: Error): void {
    this.host.destroy()
    for (const read of this.pending.values()) {
      read.reject(error)
    }
  }

  async read(query: WorktreeStatQuery, signal?: AbortSignal): Promise<WorktreeStatResponse> {
    if (this.reads.pendingCount >= MAX_QUEUED_READS) {
      throw new Error('Worktree stat queue is full')
    }
    const release = await this.reads.acquire(
      query.type === 'git-common' || query.type === 'folder-markers' ? 1 : 0,
      signal
    )
    if (signal?.aborted) {
      release()
      throw signal.reason
    }
    const id = ++this.nextId
    const response = Promise.withResolvers<WorktreeStatResponse>()
    const abort = () => response.reject(new Error('Worktree stat read aborted'))
    const timeout = setTimeout(
      () => response.reject(new Error('Worktree stat worker timed out')),
      WORKTREE_STAT_TIMEOUT_MS
    )
    timeout.unref?.()
    signal?.addEventListener('abort', abort, { once: true })
    this.pending.set(id, response)
    try {
      const worker = this.host.ensure()
      if (!worker) {
        throw new Error('Worktree stat worker unavailable')
      }
      this.host.clearIdleTimer()
      const request: WorktreeStatRequest = { ...query, id }
      worker.postMessage(request)
      return await response.promise
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
      this.pending.delete(id)
      release()
      if (this.pending.size === 0) {
        this.host.scheduleIdleTeardown()
      }
    }
  }
}

let client: WorktreeStatClient | undefined

export function installWorktreeStatWorker(factory: WorkerThreadFactory): void {
  client = new WorktreeStatClient(factory)
}

export async function readWorktreeStats(
  query: WorktreeStatQuery,
  signal?: AbortSignal
): Promise<WorktreeStatResult> {
  if (!client) {
    // Node hosts and test callers have no Electron utility host installed.
    const { runWorktreeStatQuery } = await import('./worktree-stat-queries')
    return runWorktreeStatQuery(query)
  }
  const current = client
  const read = () => current.read(query, signal)
  // The caller keeps its last accepted snapshot, so a lost reply can be retried safely.
  const response = await read().catch(read)
  if (!response.ok) {
    throw new Error(response.error)
  }
  return response.result
}
