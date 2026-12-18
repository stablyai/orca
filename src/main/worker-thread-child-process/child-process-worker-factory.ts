import { SHARE_ENV, type Worker } from 'node:worker_threads'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../worker-threads/worker-thread-entry-path'

const WORKER_ENTRY_FILENAME = 'worker-thread-child-process-entry.js'

export function createChildProcessWorker(): Worker {
  const workerPath = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    WORKER_ENTRY_FILENAME
  )
  // A missing entry surfaces as the worker's own error before it answers, which retires the host (failedToStart).
  // SHARE_ENV shares main's live process.env so worker spawns see runtime PATH hydration without cloning process.env on main.
  return spawnWorkerThread(workerPath, { name: 'topo-child-process-spawner', env: SHARE_ENV })
}
