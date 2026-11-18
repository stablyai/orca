import type { Worker } from 'node:worker_threads'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import { PROFILE_STATE_WRITER_AWAIT_INITIALIZATION } from './profile-state-writer-protocol'
import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'

/** An unclaimed thread is discarded after this long; a host that never opens its store frees it. */
const PREWARMED_WRITER_TTL_MS = 30_000

type PrewarmedWriter = {
  workerPath: string
  worker: Worker
  failed: boolean
  release: () => void
}

let prewarmed: PrewarmedWriter | null = null

/**
 * Starts the profile writer thread now (~40 ms of thread and module startup), so the store's
 * writer adopts a booted thread instead of waiting for one. Best effort: on any failure the
 * writer starts its own thread as before.
 */
export function prewarmProfileStateWriterThread(workerPath?: string): void {
  if (workerPath === undefined) {
    // Resolved off the event loop's sync path; the writer resolves the same file the same way.
    void resolveWriterWorkerPathAsync().then(prewarmProfileStateWriterThread, () => {})
    return
  }
  if (prewarmed) {
    return
  }
  let worker: Worker
  try {
    worker = spawnWorkerThread(workerPath, {
      name: 'orca-profile-state-writer',
      workerData: PROFILE_STATE_WRITER_AWAIT_INITIALIZATION,
      execArgv: []
    })
  } catch {
    return
  }
  const entry: PrewarmedWriter = { workerPath, worker, failed: false, release: () => {} }
  const fail = (): void => {
    entry.failed = true
  }
  const expiry = setTimeout(() => {
    if (prewarmed === entry) {
      prewarmed = null
      entry.release()
      void worker.terminate().catch(() => {})
    }
  }, PREWARMED_WRITER_TTL_MS)
  expiry.unref()
  entry.release = () => {
    clearTimeout(expiry)
    worker.off('error', fail)
    worker.off('exit', fail)
  }
  worker.on('error', fail)
  worker.on('exit', fail)
  // Unclaimed, it must not keep the process alive.
  worker.unref()
  prewarmed = entry
}

/** The prewarmed thread for this entry if it is still healthy; otherwise null (spawn one). */
export function takePrewarmedProfileStateWriterThread(workerPath: string): Worker | null {
  const entry = prewarmed
  if (!entry) {
    return null
  }
  prewarmed = null
  entry.release()
  if (entry.failed || entry.workerPath !== workerPath) {
    void entry.worker.terminate().catch(() => {})
    return null
  }
  entry.worker.ref()
  return entry.worker
}

/** The writer worker entry, as profile-state-writer-worker-path resolves it, without sync fs. */
async function resolveWriterWorkerPathAsync(moduleDir = __dirname): Promise<string> {
  const entry = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(moduleDir),
    'profile-state-writer-worker-entry.js'
  )
  for (const candidate of [
    entry,
    join(dirname(entry), '..', 'profile-state-writer-worker-entry.js')
  ]) {
    if (
      await access(candidate).then(
        () => true,
        () => false
      )
    ) {
      return candidate
    }
  }
  return entry
}
