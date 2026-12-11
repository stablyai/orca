import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import { LazyWorkerThreadHost } from '../../../worker-threads/lazy-worker-thread-host'
import type { WorkerThreadFactory } from '../../../worker-threads/worker-thread-transport'
import type { WorktreeStatQueries } from './worktree-stat-queries'
import {
  WORKTREE_STAT_CAPACITY,
  type WorktreeStatQuery,
  type WorktreeStatReply,
  type WorktreeStatResponse,
  type WorktreeStatResult
} from './worktree-stat-protocol'

const WORKTREE_STAT_TIMEOUT_MS = 30_000
const ACTIVITY_REPLY_TIMEOUT_MS = 2_000
const MAX_QUEUED_READS = 2048
const DEGRADED_CRASH_LIMIT = 3
const DEGRADED_COOLDOWN_MS = 5 * 60_000
export const WORKTREE_STAT_RETRY_MS = 2_000
const statOwners = new Set<number>()

type Pending = { resolve: (r: WorktreeStatReply) => void; reject: (e: Error) => void }

class WorktreeStatClient {
  private nextId = 0
  private nextRestartAt = 0
  private deaths = 0
  private degradedUntil = 0
  private readonly reads = new PrioritySemaphore(8)
  private readonly pending = new Map<number, Pending>()
  private readonly host: LazyWorkerThreadHost<WorktreeStatReply>

  constructor(factory: WorkerThreadFactory) {
    this.host = new LazyWorkerThreadHost({
      factory,
      idleTeardownMs: 10 * 60_000,
      onMessage: (reply) => {
        const cap = 'ok' in reply && !reply.ok && reply.error === WORKTREE_STAT_CAPACITY
        if (cap && this.pending.has(reply.id) && Date.now() >= this.nextRestartAt) {
          this.nextRestartAt = Date.now() + WORKTREE_STAT_TIMEOUT_MS
          this.disconnect(new Error(reply.error))
        } else {
          this.pending.get(reply.id)?.resolve(reply)
        }
      },
      onExit: (code) => this.fail(new Error(`Worktree stat worker exited with code ${code}`)),
      onError: (error) => this.fail(error),
      isIdle: () => this.pending.size === 0 && statOwners.size === 0,
      onUnavailable: (error) => console.warn('[worktree-stat] Worker unavailable:', error),
      awaitRetirement: true
    })
  }

  private fail(error: Error): void {
    if (++this.deaths >= DEGRADED_CRASH_LIMIT) {
      this.degradedUntil = Date.now() + DEGRADED_COOLDOWN_MS
      this.deaths = 0
    }
    this.disconnect(error)
  }

  resetFallback(): void {
    this.degradedUntil = this.deaths = 0
  }

  disconnect(error: Error): void {
    this.host.destroy()
    this.pending.forEach((read) => read.reject(error))
  }

  async read(query: WorktreeStatQuery, signal?: AbortSignal): Promise<WorktreeStatResponse | null> {
    if (Date.now() < this.degradedUntil) {
      return null
    }
    if (this.reads.pendingCount >= MAX_QUEUED_READS) {
      throw new Error('Worktree stat queue is full')
    }
    const priority = query.type === 'git-common' || query.type === 'folder-markers' ? 1 : 0
    const release = await this.reads.acquire(priority, signal)
    const id = ++this.nextId
    const response = Promise.withResolvers<WorktreeStatResponse>()
    const abort = () => {
      this.postControl({ id, type: 'cancel' })
      response.reject(new Error('Worktree stat read aborted'))
    }
    let timeout: NodeJS.Timeout | undefined
    signal?.addEventListener('abort', abort, { once: true })
    try {
      signal?.throwIfAborted()
      const worker = Date.now() < this.degradedUntil ? null : this.host.ensure()
      if (!worker) {
        return null
      }
      this.host.clearIdleTimer()
      const armReadCheck = (): void => {
        timeout = setTimeout(() => {
          const stall = () => this.disconnect(new Error('Worktree stat worker stopped responding'))
          timeout = setTimeout(stall, ACTIVITY_REPLY_TIMEOUT_MS)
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
          if (!('active' in reply)) {
            this.deaths = 0
            response.resolve(reply)
          } else if (reply.active) {
            clearTimeout(timeout)
            release()
            armReadCheck()
          } else {
            clearTimeout(timeout)
            response.reject(new Error('Worktree stat reply was lost'))
          }
        },
        reject: response.reject
      })
      armReadCheck()
      worker.postMessage({ ...query, id })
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
    } catch {}
    if (statOwners.size === 0 && this.pending.size === 0) {
      this.host.scheduleIdleTeardown()
    }
  }
}

let client: WorktreeStatClient | undefined
let nextOwner = 0
let localRevision = 0
let hasLocalCheckpoints = false
let localClearGen = 0
let localQueries: Promise<WorktreeStatQueries> | undefined

function loadLocalQueries(): Promise<WorktreeStatQueries> {
  if (!localQueries) {
    const pending = import('./worktree-stat-queries')
      .catch((error: unknown) => {
        if (localQueries === pending) {
          localQueries = undefined
        }
        throw error
      })
      .then((m) => new m.WorktreeStatQueries())
    localQueries = pending
  }
  return localQueries
}

export function createWorktreeStatOwner(): { owner: number; forget: () => void } {
  const owner = ++nextOwner
  statOwners.add(owner)
  const forget = (): void => {
    statOwners.delete(owner)
    client?.postControl({ owner, type: 'forget' })
    void localQueries?.then((q) => q.forget(owner))
  }
  return { owner, forget }
}

export function installWorktreeStatWorker(factory?: WorkerThreadFactory): void {
  client?.disconnect(new Error('Worktree stat worker replaced'))
  client = factory ? new WorktreeStatClient(factory) : undefined
}

export const resetWorktreeStatFallback = (): void => client?.resetFallback()

export async function readWorktreeStats(
  query: WorktreeStatQuery,
  signal?: AbortSignal,
  bootstrap = false
): Promise<WorktreeStatResult> {
  if (bootstrap) {
    const deadline = new AbortController()
    const expired = Promise.withResolvers<never>()
    const timeout = setTimeout(() => {
      deadline.abort()
      expired.reject(deadline.signal.reason)
    }, 5_000)
    timeout.unref?.()
    const bounded = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal
    return Promise.race([readWorktreeStats(query, bounded), expired.promise]).finally(() =>
      clearTimeout(timeout)
    )
  }
  const response = client ? await client.read(query, signal) : null
  if (response) {
    if (hasLocalCheckpoints) {
      hasLocalCheckpoints = false
      localClearGen++
      void localQueries?.then((q) => q.clear())
    }
    if (!response.ok) {
      throw new Error(response.error)
    }
    return response.result
  }
  const gen = localClearGen
  const queries = await loadLocalQueries()
  hasLocalCheckpoints = true
  return queries.run(query, --localRevision, signal, true).finally(() => {
    if (localClearGen === gen) {
      hasLocalCheckpoints = true
    } else if ('owner' in query) {
      queries.forget(query.owner)
    }
  })
}
