import type { WorkerThreadRole } from '../worker-threads/worker-thread-roles'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../worker-threads/worker-thread-entry-path'
import type { WorkerRequestTransport } from '../worker-threads/worker-thread-transport'

const WORKER_ENTRY_FILENAME = 'worker-thread-child-process-entry.js'

export type ChildProcessWorkerSpawner = (
  filename: string,
  name: WorkerThreadRole
) => WorkerRequestTransport

export function createInProcessChildProcessWorker(baseDir: string): WorkerRequestTransport {
  const workerPath = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(baseDir),
    WORKER_ENTRY_FILENAME
  )
  return spawnWorkerThread(workerPath, { name: 'orca-child-process-spawner' })
}

export function createHostedChildProcessWorker(
  baseDir: string,
  spawner: ChildProcessWorkerSpawner
): WorkerRequestTransport {
  const workerPath = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(baseDir),
    WORKER_ENTRY_FILENAME
  )
  return spawner(workerPath, 'orca-child-process-spawner')
}

function currentPathEnv(): string | undefined {
  return process.platform === 'win32' ? (process.env.Path ?? process.env.PATH) : process.env.PATH
}

/** Syncs main's current env to a fresh worker and whenever PATH changes. */
export class WorkerThreadEnvSync {
  private lastSyncedPath: string | undefined = undefined
  private envSynced = false

  resetForFreshWorker(): void {
    this.envSynced = false
    this.lastSyncedPath = undefined
  }

  syncEnv(worker: WorkerRequestTransport | null): void {
    if (!worker) {
      return
    }
    const pathNow = currentPathEnv()
    try {
      worker.postMessage({ type: 'sync-env', env: { ...process.env } })
      this.lastSyncedPath = pathNow
      this.envSynced = true
    } catch {
      // Worker is exiting; the next worker will sync current env on first use.
    }
  }

  syncEnvIfNeeded(worker: WorkerRequestTransport | null): void {
    const pathNow = currentPathEnv()
    if (!this.envSynced || pathNow !== this.lastSyncedPath) {
      this.syncEnv(worker)
    }
  }
}
