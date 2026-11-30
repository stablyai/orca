// Startup opens and migrates orchestration.db on a worker thread before main's first use. Main still runs
// the same open on its own connection afterwards, against a current schema, so a failure here only logs and
// main's own open then fails or recovers exactly as it would without this.
import type { Worker } from 'node:worker_threads'
import { spawnWorkerThread } from '../../../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../../worker-threads/worker-thread-entry-path'
import {
  OPEN_STATE,
  type OrchestrationDbOpenData,
  type OrchestrationDbOpenResult
} from './orchestration-db-open-protocol'

const WORKER_ENTRY_FILENAME = 'orchestration-db-open-entry.js'
// A launch that never uses the database stops holding it open after this.
const UNUSED_RELEASE_MS = 120_000

export type OrchestrationDbStartupOpen = {
  /** Settles, never rejects, once the thread has finished, failed or exited. */
  readonly settled: Promise<void>
  /** For a synchronous first use before `settled`: claims the open for main when the thread has not
   *  begun it, otherwise blocks until the thread's open is done, however long its migration takes, as
   *  main's own open did. Throws the thread's failure to the caller that waited (one lock wait, as before). */
  waitSync(): void
  /** Once main's own connection is open, or at quit: the thread closes its connection and exits. */
  release(): Promise<void>
}

function spawnOpenThread(data: OrchestrationDbOpenData): Worker {
  return spawnWorkerThread(
    resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_ENTRY_FILENAME),
    { name: 'orca-orchestration-db-open', workerData: data }
  )
}

/** Null when the thread cannot start; main then opens as before. */
export function startOrchestrationDbStartupOpen(
  path: string,
  spawn: (data: OrchestrationDbOpenData) => Worker = spawnOpenThread
): OrchestrationDbStartupOpen | null {
  const state = new Int32Array(new SharedArrayBuffer(4))
  let worker: Worker
  try {
    worker = spawn({ path, state })
  } catch (error) {
    console.warn('[orchestration] database open thread did not start; main opens it', error)
    return null
  }
  const settled = new Promise<void>((resolve) => {
    const finish = (): void => {
      // A thread that died before claiming leaves the open to main; one that died inside it has failed.
      Atomics.compareExchange(state, 0, OPEN_STATE.NOT_STARTED, OPEN_STATE.MAIN_CLAIMED)
      Atomics.compareExchange(state, 0, OPEN_STATE.THREAD_OPENING, OPEN_STATE.THREAD_FAILED)
      resolve()
    }
    worker.once('message', (result: OrchestrationDbOpenResult) => {
      if (!result.ok && 'error' in result) {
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
      const before = Atomics.compareExchange(
        state,
        0,
        OPEN_STATE.NOT_STARTED,
        OPEN_STATE.MAIN_CLAIMED
      )
      if (before !== OPEN_STATE.THREAD_OPENING) {
        return
      }
      const startedAt = performance.now()
      while (Atomics.load(state, 0) === OPEN_STATE.THREAD_OPENING) {
        Atomics.wait(state, 0, OPEN_STATE.THREAD_OPENING)
      }
      console.warn(
        `[orchestration] a first use waited ${Math.round(performance.now() - startedAt)} ms for the database open thread`
      )
      if (Atomics.load(state, 0) === OPEN_STATE.THREAD_FAILED) {
        // Later uses open on main, as they would have.
        throw new Error('The orchestration database failed to open on its startup thread.')
      }
    }
  }
}
