import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import { LazyWorkerThreadHost } from '../../../worker-threads/lazy-worker-thread-host'
import type { WorkerThreadFactory } from '../../../worker-threads/worker-thread-transport'
import type { WorktreeStatQueries } from './worktree-stat-queries'
import type {
  WorktreeStatQuery,
  WorktreeStatReply,
  WorktreeStatRequest,
  WorktreeStatResponse,
  WorktreeStatResult
} from './worktree-stat-protocol'

const WORKTREE_STAT_TIMEOUT_MS = 30_000
const ACTIVITY_REPLY_TIMEOUT_MS = 2_000
const MAX_QUEUED_READS = 2048
export const WORKTREE_STAT_RETRY_MS = 2_000
const statOwners = new Set<number>()

type PendingRead = {
  resolve: (response: WorktreeStatReply) => void
  reject: (error: Error) => void
}

class WorktreeStatClient {
  private nextId = 0
  private readonly reads = new PrioritySemaphore(8)
  private readonly pending = new Map<number, PendingRead>()
  private readonly host: LazyWorkerThreadHost<WorktreeStatReply>

  constructor(factory: WorkerThreadFactory) {
    this.host = new LazyWorkerThreadHost({
      factory,
      idleTeardownMs: 10 * 60_000,
      onMessage: (response) => this.pending.get(response.id)?.resolve(response),
      onExit: (code) => this.disconnect(new Error(`Worktree stat worker exited with code ${code}`)),
      onError: (error) => this.disconnect(error),
      isIdle: () => this.pending.size === 0 && statOwners.size === 0,
      onUnavailable: (error) => console.warn('[worktree-stat] Worker unavailable:', error),
      awaitRetirement: true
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
    const abort = () => {
      this.postControl({ id, type: 'cancel' })
      response.reject(new Error('Worktree stat read aborted'))
    }
    let timeout: NodeJS.Timeout | undefined
    signal?.addEventListener('abort', abort, { once: true })
    try {
      const worker = this.host.ensure()
      if (!worker) {
        throw new Error('Worktree stat worker unavailable')
      }
      this.host.clearIdleTimer()
      const request: WorktreeStatRequest = { ...query, id }
      const armReadCheck = (): void => {
        timeout = setTimeout(() => {
          timeout = setTimeout(() => {
            this.disconnect(new Error('Worktree stat worker stopped responding'))
          }, ACTIVITY_REPLY_TIMEOUT_MS)
          timeout.unref?.()
          try {
            worker.postMessage({ id, type: 'read-active' })
          } catch (error) {
            this.disconnect(error instanceof Error ? error : new Error(String(error)))
          }
        }, WORKTREE_STAT_TIMEOUT_MS)
        timeout.unref?.()
      }
      this.pending.set(id, {
        resolve: (reply) => {
          if ('active' in reply) {
            clearTimeout(timeout)
            if (reply.active) {
              release()
              armReadCheck()
            } else {
              response.reject(new Error('Worktree stat reply was lost'))
            }
          } else {
            response.resolve(reply)
          }
        },
        reject: response.reject
      })
      armReadCheck()
      worker.postMessage(request)
      return await response.promise
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
      this.pending.delete(id)
      release()
      if (this.pending.size === 0 && statOwners.size === 0) {
        this.host.scheduleIdleTeardown()
      }
    }
  }

  postControl(message: { id: number; type: 'cancel' } | { owner: number; type: 'forget' }): void {
    try {
      this.host.current?.postMessage(message)
    } catch {
      // A closed worker already dropped its in-flight reads and checkpoints.
    }
    if (statOwners.size === 0 && this.pending.size === 0) {
      this.host.scheduleIdleTeardown()
    }
  }
}

let client: WorktreeStatClient | undefined
let nextOwner = 0
let localRevision = 0
let localQueries: Promise<WorktreeStatQueries> | undefined

export function createWorktreeStatOwner(): { owner: number; forget: () => void } {
  const owner = ++nextOwner
  statOwners.add(owner)
  return {
    owner,
    forget: () => {
      statOwners.delete(owner)
      client?.postControl({ owner, type: 'forget' })
      void localQueries?.then((queries) => queries.forget(owner))
    }
  }
}

export function installWorktreeStatWorker(factory: WorkerThreadFactory): void {
  client = new WorktreeStatClient(factory)
}

export async function readWorktreeStats(
  query: WorktreeStatQuery,
  signal?: AbortSignal,
  bootstrap = false
): Promise<WorktreeStatResult> {
  if (bootstrap) {
    const deadline = new AbortController()
    const timeout = setTimeout(() => deadline.abort(), 5_000)
    timeout.unref?.()
    try {
      return await readWorktreeStats(
        query,
        signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal
      )
    } finally {
      clearTimeout(timeout)
    }
  }
  if (!client) {
    // Node hosts and test callers have no Electron utility host installed.
    localQueries ??= import('./worktree-stat-queries').then(
      ({ WorktreeStatQueries }) => new WorktreeStatQueries()
    )
    return (await localQueries).run(query, ++localRevision, signal)
  }
  const response = await client.read(query, signal)
  if (!response.ok) {
    throw new Error(response.error)
  }
  return response.result
}
