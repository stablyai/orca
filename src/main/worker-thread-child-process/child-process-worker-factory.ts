import { SHARE_ENV, type Worker } from 'node:worker_threads'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../worker-threads/worker-thread-entry-path'

export const CHILD_PROCESS_WORKER_ENTRY = 'worker-thread-child-process-entry.js'

export function createChildProcessWorker(mode?: 'runtime-ipc'): Worker {
  const workerPath = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    CHILD_PROCESS_WORKER_ENTRY
  )
  // A missing entry surfaces as the worker's own error before it answers, which makes the host back off.
  // SHARE_ENV shares main's live process.env so worker spawns see runtime PATH hydration without cloning process.env on main.
  return spawnWorkerThread(workerPath, {
    name: 'orca-child-process-spawner',
    env: SHARE_ENV,
    workerData: mode,
    // Keep idle runtime threads from holding as much uncollected short-lived memory.
    ...(mode === 'runtime-ipc' ? { resourceLimits: { maxYoungGenerationSizeMb: 2 } } : {})
  })
}
