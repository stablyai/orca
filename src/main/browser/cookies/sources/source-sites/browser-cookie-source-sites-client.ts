import type { Worker } from 'node:worker_threads'
import type { BrowserCookieSourceSitesResult } from '../../../../../shared/browser/cookies/browser-cookie-source-sites'
import { spawnWorkerThread } from '../../../../worker-threads/worker-thread-spawn'
import { WorkerThreadRequestQueue } from '../../../../worker-threads/worker-thread-request-queue'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../../worker-threads/worker-thread-entry-path'
import type {
  CookieSourceSitesWorkerRequest,
  CookieSourceSitesWorkerResponse
} from './browser-cookie-source-sites-protocol'

const WORKER_FILENAME = 'browser-cookie-source-sites-worker-entry.js'
const WORKER_TIMEOUT_MS = 60_000
const IDLE_TEARDOWN_MS = 10_000

function createWorker(): Worker {
  return spawnWorkerThread(
    resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_FILENAME),
    { name: 'orca-cookie-source-sites' }
  )
}

let queue: WorkerThreadRequestQueue<
  CookieSourceSitesWorkerRequest,
  CookieSourceSitesWorkerResponse
> | null = null
const inFlight = new Map<string, Promise<BrowserCookieSourceSitesResult>>()

/** A source profile's sites for the chosen-sites import, read by a worker thread. */
export function listCookieImportSourceSitesInWorker(request: {
  browserFamily: string
  browserProfile?: string
}): Promise<BrowserCookieSourceSitesResult> {
  const key = `${request.browserFamily}\0${request.browserProfile ?? ''}`
  const existing = inFlight.get(key)
  if (existing) {
    return existing
  }
  queue ??= new WorkerThreadRequestQueue({
    factory: createWorker,
    idleTeardownMs: IDLE_TEARDOWN_MS,
    maxConsecutiveDeaths: 3,
    createUnavailableError: (message) => new Error(`Site list unavailable: ${message}`),
    describeTimeout: (timeoutMs) => `Reading sites timed out after ${timeoutMs / 1000}s`,
    describeExit: (code) => `Site reader exited with code ${code}`,
    describeCrashLoop: (error) => `Site reader crashed repeatedly: ${error}`,
    onUnavailable: (error) =>
      console.warn('[browser] cookie source sites worker unavailable:', error)
  })
  const run = queue
    .dispatch((id) => ({ id, ...request }), WORKER_TIMEOUT_MS)
    .then(
      (response) => response.result,
      (error: unknown) => ({
        ok: false as const,
        reason: error instanceof Error ? error.message : String(error)
      })
    )
    .finally(() => {
      inFlight.delete(key)
    })
  inFlight.set(key, run)
  return run
}
