// Startup opens and migrates orchestration.db asynchronously on a worker thread before main's first
// use. Early callers await `whenReady` instead of blocking main; main then opens its own connection
// against a warm WAL and current schema and releases the worker.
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
// A launch that never uses the database stops holding it open after this.
const UNUSED_RELEASE_MS = 120_000

export type OrchestrationDbStartupOpen = {
  /** Resolves once the startup open has finished (retrying once on unexpected worker death, then
   *  falling back to main). Rejects if the worker reported a SQLite open error. */
  readonly whenReady: Promise<void>
  /** True while the startup open worker has not yet settled. */
  isPending(): boolean
  /** True once the worker completed initialization of an existing file and is still holding it open. */
  isWarmed(): boolean
  /** Once main's own connection is open, or at quit: awaits any in-flight open, then closes the
   *  worker's connection and waits for exit. */
  release(): Promise<void>
}

function spawnOpenThread(data: OrchestrationDbOpenData): Worker {
  return spawnWorkerThread(
    resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_ENTRY_FILENAME),
    { name: 'orca-orchestration-db-open', workerData: data }
  )
}

type AttemptOutcome =
  | { kind: 'ok'; existed: boolean }
  | { kind: 'db-error'; error: Error }
  | { kind: 'worker-died'; error: Error }

function toDbError(result: Extract<OrchestrationDbOpenResult, { ok: false }>): Error {
  const error = new Error(result.error)
  if (result.code) {
    Object.assign(error, { code: result.code })
  }
  return error
}

/** Null when the initial thread cannot start; main then opens as before. */
export function startOrchestrationDbStartupOpen(
  path: string,
  spawn: (data: OrchestrationDbOpenData) => Worker = spawnOpenThread
): OrchestrationDbStartupOpen | null {
  let firstWorker: Worker
  try {
    firstWorker = spawn({ path })
  } catch (error) {
    console.warn('[orchestration] database open thread did not start; main opens it', error)
    return null
  }

  let pending = true
  let releasing = false
  let holdingConnection = false
  let activeWorker: Worker | null = firstWorker
  let activeExited: Promise<void> = Promise.resolve()
  let unusedRelease: ReturnType<typeof setTimeout> | undefined

  const runWorker = (worker: Worker): Promise<AttemptOutcome> => {
    activeWorker = worker
    let settled = false
    let resolveExited!: () => void
    activeExited = new Promise<void>((resolve) => {
      resolveExited = resolve
    })

    return new Promise<AttemptOutcome>((resolve) => {
      let workerError: Error | null = null
      const finish = (outcome: AttemptOutcome): void => {
        if (settled) {
          return
        }
        settled = true
        resolve(outcome)
      }

      worker.once('message', (result: OrchestrationDbOpenResult) => {
        if (result.ok) {
          finish({ kind: 'ok', existed: result.existed })
          return
        }
        console.warn(`[orchestration] database open off the main thread failed: ${result.error}`)
        finish({ kind: 'db-error', error: toDbError(result) })
      })

      worker.once('error', (error) => {
        workerError = error instanceof Error ? error : new Error(String(error))
        console.warn('[orchestration] database open thread failed', workerError)
        // Wait for exit so OS handles/locks are released before any retry.
      })

      worker.once('exit', (code) => {
        if (activeWorker === worker) {
          holdingConnection = false
          activeWorker = null
        }
        resolveExited()
        finish({
          kind: 'worker-died',
          error:
            workerError ??
            new Error(`The orchestration database open thread exited unexpectedly (code ${code}).`)
        })
      })
    })
  }

  const whenReady: Promise<void> = (async () => {
    let outcome = await runWorker(firstWorker)
    if (outcome.kind === 'worker-died' && !releasing) {
      await activeExited
      if (!releasing) {
        console.warn('[orchestration] database open thread died mid-open; retrying once')
        let retryWorker: Worker
        try {
          retryWorker = spawn({ path })
        } catch (error) {
          console.warn('[orchestration] retry open thread did not start; main opens it', error)
          clearTimeout(unusedRelease)
          return
        }
        outcome = await runWorker(retryWorker)
      }
    }
    if (outcome.kind === 'ok') {
      holdingConnection = outcome.existed && activeWorker !== null
      if (!holdingConnection) {
        clearTimeout(unusedRelease)
      }
      return
    }
    clearTimeout(unusedRelease)
    if (outcome.kind === 'worker-died') {
      // Worker crashed twice without a SQLite error: fall back to main opening as before.
      console.warn(
        '[orchestration] database open thread exited twice; main opens it',
        outcome.error
      )
      return
    }
    throw outcome.error
  })().finally(() => {
    pending = false
  })

  // Prevent unhandled rejection if a launch never awaits `whenReady`; callers awaiting it still see the error.
  void whenReady.catch(() => {})

  let released: Promise<void> | null = null
  const release = (): Promise<void> => {
    releasing = true
    clearTimeout(unusedRelease)
    released ??= whenReady
      .catch(() => {})
      .then(() => {
        if (holdingConnection && activeWorker) {
          holdingConnection = false
          activeWorker.postMessage('release')
        }
        return activeExited
      })
    return released
  }

  unusedRelease = setTimeout(() => void release(), UNUSED_RELEASE_MS)
  unusedRelease.unref()

  return {
    whenReady,
    isPending: () => pending,
    isWarmed: () => !pending && holdingConnection && activeWorker !== null,
    release
  }
}
