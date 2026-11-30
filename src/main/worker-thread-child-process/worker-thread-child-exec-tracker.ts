import type { WorkerThreadRole } from '../worker-threads/worker-thread-roles'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../worker-threads/worker-thread-entry-path'
import type { WorkerRequestTransport } from '../worker-threads/worker-thread-transport'
import type {
  WorkerThreadExecResult,
  WorkerThreadExecSpec
} from './worker-thread-child-process-protocol'

const WORKER_ENTRY_FILENAME = 'worker-thread-child-process-entry.js'

export type ChildProcessWorkerSpawner = (
  filename: string,
  name: WorkerThreadRole
) => WorkerRequestTransport

let childProcessWorkerSpawner: ChildProcessWorkerSpawner | null = null

export function setChildProcessWorkerSpawner(spawner: ChildProcessWorkerSpawner | null): void {
  childProcessWorkerSpawner = spawner
}

export function createDefaultChildProcessWorker(baseDir: string): WorkerRequestTransport {
  const workerPath = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(baseDir),
    WORKER_ENTRY_FILENAME
  )
  if (childProcessWorkerSpawner) {
    return childProcessWorkerSpawner(workerPath, 'orca-child-process-spawner')
  }
  return spawnWorkerThread(workerPath, { name: 'orca-child-process-spawner' })
}

export type WorkerExecHooks = {
  signal?: AbortSignal
  onChildTerminated?: () => void
  onWorkerLost?: () => void
  workerLossEndsLifetime?: boolean
}

type PendingExec = {
  resolve: (result: WorkerThreadExecResult) => void
  reject: (error: Error) => void
  cleanup: () => void
  onChildTerminated?: () => void
  onWorkerLost?: () => void
  workerLossEndsLifetime: boolean
}

type RetainedExec = {
  onChildTerminated?: () => void
  onWorkerLost?: () => void
  workerLossEndsLifetime: boolean
}

function currentPathEnv(): string | undefined {
  return process.platform === 'win32' ? (process.env.Path ?? process.env.PATH) : process.env.PATH
}

/** Tracks in-flight single-RPC exec calls and keeps the worker's base env synced when PATH changes. */
export class WorkerThreadExecTracker {
  private readonly pending = new Map<number, PendingExec>()
  private readonly retained = new Map<number, RetainedExec>()
  private lastSyncedPath: string | undefined = undefined
  private envSynced = false

  get isEmpty(): boolean {
    return this.pending.size === 0 && this.retained.size === 0
  }

  resetForFreshWorker(): void {
    this.envSynced = false
    this.lastSyncedPath = currentPathEnv()
  }

  syncEnv(worker: WorkerRequestTransport | null): void {
    if (!worker) {
      return
    }
    this.lastSyncedPath = currentPathEnv()
    this.envSynced = true
    try {
      worker.postMessage({ type: 'sync-env', env: { ...process.env } })
    } catch {
      // Worker is exiting; the next worker will inherit or sync current env.
    }
  }

  syncEnvIfNeeded(worker: WorkerRequestTransport | null): void {
    const pathNow = currentPathEnv()
    if (!this.envSynced) {
      this.envSynced = true
      if (pathNow !== this.lastSyncedPath || process.env.VITEST) {
        this.syncEnv(worker)
      }
      return
    }
    if (pathNow !== this.lastSyncedPath) {
      this.syncEnv(worker)
    }
  }

  start(
    id: number,
    spec: WorkerThreadExecSpec,
    hooks: WorkerExecHooks,
    getWorker: () => WorkerRequestTransport | null,
    abandonedCode: string,
    onIdleCheck: () => void
  ): Promise<WorkerThreadExecResult> {
    return new Promise<WorkerThreadExecResult>((resolve, reject) => {
      const worker = getWorker()
      if (!worker) {
        hooks.onChildTerminated?.()
        reject(
          Object.assign(new Error('Child process worker is unavailable'), { code: abandonedCode })
        )
        return
      }
      const onAbort = (): void => {
        try {
          getWorker()?.postMessage({ type: 'cancel-exec', id })
        } catch {
          // Worker is gone; abandonAll will settle this pending exec.
        }
      }
      const cleanup = (): void => {
        hooks.signal?.removeEventListener('abort', onAbort)
      }
      this.pending.set(id, {
        resolve,
        reject,
        cleanup,
        onChildTerminated: hooks.onChildTerminated,
        onWorkerLost: hooks.onWorkerLost,
        workerLossEndsLifetime: hooks.workerLossEndsLifetime === true || !hooks.onChildTerminated
      })
      hooks.signal?.addEventListener('abort', onAbort, { once: true })
      try {
        worker.postMessage({ type: 'exec', id, spec })
        if (hooks.signal?.aborted) {
          onAbort()
        }
      } catch (error) {
        this.pending.delete(id)
        cleanup()
        hooks.onChildTerminated?.()
        onIdleCheck()
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  onResult(id: number, result: WorkerThreadExecResult): void {
    const entry = this.pending.get(id)
    this.pending.delete(id)
    if (!entry) {
      return
    }
    entry.cleanup()
    if (result.retainedGroup) {
      this.retained.set(id, {
        onChildTerminated: entry.onChildTerminated,
        onWorkerLost: entry.onWorkerLost,
        workerLossEndsLifetime: entry.workerLossEndsLifetime
      })
    } else {
      entry.onChildTerminated?.()
    }
    entry.resolve(result)
  }

  onTerminated(id: number): void {
    const entry = this.retained.get(id)
    this.retained.delete(id)
    entry?.onChildTerminated?.()
  }

  abandonAll(message: string, abandonedCode: string): void {
    const pending = [...this.pending.values()]
    this.pending.clear()
    const retained = [...this.retained.values()]
    this.retained.clear()
    for (const entry of pending) {
      entry.cleanup()
      entry.onWorkerLost?.()
      if (entry.workerLossEndsLifetime) {
        entry.onChildTerminated?.()
      }
      entry.reject(Object.assign(new Error(message), { code: abandonedCode }))
    }
    for (const entry of retained) {
      entry.onWorkerLost?.()
      if (entry.workerLossEndsLifetime) {
        entry.onChildTerminated?.()
      }
    }
  }
}
