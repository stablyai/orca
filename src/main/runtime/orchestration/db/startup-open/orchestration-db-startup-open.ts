// Startup opens and migrates orchestration.db on a worker thread before main's first use. Main still runs
// the same open on its own connection afterwards, now with nothing to do, so a failure here only logs and
// main's own open then fails or recovers exactly as it would without this.
import type { Worker } from 'node:worker_threads'
import { spawnWorkerThread } from '../../../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../../worker-threads/worker-thread-entry-path'
import type {
  OrchestrationDbOpenData,
  OrchestrationDbOpenResult
} from './orchestration-db-open-protocol'

const WORKER_ENTRY_FILENAME = 'orchestration-db-open-entry.js'
// A synchronous first use waits as long as its own migration would have; past this main opens anyway.
const SYNC_WAIT_CAP_MS = 60_000
// A launch that never uses the database stops holding it open after this.
const UNUSED_RELEASE_MS = 120_000

export type OrchestrationDbStartupOpen = {
  /** Settles, never rejects, once the thread has finished, failed or exited. */
  readonly settled: Promise<void>
  /** Blocks a synchronous first use that arrives before `settled` until the thread's open finished. */
  waitSync(): void
  /** Once main's own connection is open, or at quit: the thread closes its connection and exits. */
  release(): Promise<void>
}

/** Null when the thread cannot start; main then opens as before. */
export function startOrchestrationDbStartupOpen(path: string): OrchestrationDbStartupOpen | null {
  const done = new Int32Array(new SharedArrayBuffer(4))
  let worker: Worker
  try {
    worker = spawnWorkerThread(
      resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_ENTRY_FILENAME),
      {
        name: 'orca-orchestration-db-open',
        workerData: { path, done } satisfies OrchestrationDbOpenData
      }
    )
  } catch (error) {
    console.warn('[orchestration] database open thread did not start; main opens it', error)
    return null
  }
  const settled = new Promise<void>((resolve) => {
    const finish = (): void => {
      Atomics.store(done, 0, 1)
      resolve()
    }
    worker.once('message', (result: OrchestrationDbOpenResult) => {
      if (!result.ok) {
        console.warn(`[orchestration] database open off the main thread failed: ${result.error}`)
      }
      finish()
    })
    worker.once('error', (error) => {
      console.warn('[orchestration] database open thread failed; main opens it', error)
      finish()
    })
    worker.once('exit', finish)
  })
  const exited = new Promise<void>((resolve) => worker.once('exit', () => resolve()))
  let released: Promise<void> | null = null
  const release = (): Promise<void> => {
    released ??= settled.then(() => {
      clearTimeout(unusedRelease)
      worker.postMessage('release')
      return exited
    })
    return released
  }
  const unusedRelease = setTimeout(() => void release(), UNUSED_RELEASE_MS)
  unusedRelease.unref()
  return {
    settled,
    release,
    waitSync() {
      if (Atomics.load(done, 0) !== 0) {
        return
      }
      const startedAt = performance.now()
      const outcome = Atomics.wait(done, 0, 0, SYNC_WAIT_CAP_MS)
      console.warn(
        `[orchestration] a first use waited ${Math.round(performance.now() - startedAt)} ms for the database open thread (${outcome})`
      )
    }
  }
}
