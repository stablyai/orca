import type { FirefoxScan } from '../browser-cookie-detection'
import type { StagedCookieReplay } from '../../staging/browser-session-cookie-replay'
import type { Worker } from 'node:worker_threads'
import {
  PromiseSettlementWaiters,
  sharedPromiseSettlementWaiters
} from '#shared/concurrency/promise-settlement-waiters'
import type { BrowserCookieSourceSitesResult } from '../../../../../shared/browser/cookies/browser-cookie-source-sites'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { spawnWorkerThread } from '../../../../worker-threads/worker-thread-spawn'
import { WorkerThreadRequestQueue } from '../../../../worker-threads/worker-thread-request-queue'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../../worker-threads/worker-thread-entry-path'
import type {
  CookieSiteSource,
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

const createQueue = () =>
  new WorkerThreadRequestQueue<CookieSourceSitesWorkerRequest, CookieSourceSitesWorkerResponse>({
    awaitRetirement: true,
    factory: createWorker,
    idleTeardownMs: IDLE_TEARDOWN_MS,
    maxConsecutiveDeaths: 3,
    createUnavailableError: (message) => new Error(`Cookie worker unavailable: ${message}`),
    describeTimeout: (timeoutMs) => `Cookie operation timed out after ${timeoutMs / 1000}s`,
    describeExit: (code) => `Cookie worker exited with code ${code}`,
    describeCrashLoop: (error) => `Cookie worker crashed repeatedly: ${error}`,
    onUnavailable: (error) =>
      console.warn('[browser] cookie source sites worker unavailable:', error)
  })

const queue = createQueue()
// Profile discovery must not queue behind a stalled site listing or delay a staged replay.
const discovery = createQueue()

const detecting = new Map<string | undefined, Promise<FirefoxScan>>()

export function detectFirefoxInWorker(directory?: string): Promise<FirefoxScan> {
  const pending = detecting.get(directory)
  if (pending) {
    return pending
  }
  const scan = discovery
    .dispatch((id) => ({ id, kind: 'firefox', directory }), WORKER_TIMEOUT_MS)
    .then((response) => {
      if (response.kind !== 'firefox') {
        throw new Error('Unexpected Firefox discovery response')
      }
      return response.result
    })
    .finally(() => {
      detecting.delete(directory)
    })
  detecting.set(directory, scan)
  return scan
}

export async function replayStagedCookiesInWorker(replay: StagedCookieReplay): Promise<string[]> {
  try {
    const response = await queue.dispatch(
      (id) => ({ id, kind: 'replay', replay }),
      WORKER_TIMEOUT_MS
    )
    if (response.kind !== 'replay') {
      throw new Error('Unexpected cookie worker response')
    }
    return response.completed
  } catch (error) {
    // A terminated worker may still be writing SQLite until it actually exits.
    await queue.retired()
    throw error
  }
}

export async function countProfilePasswordsInWorker(
  directory: string,
  signal?: AbortSignal
): Promise<number | undefined> {
  const result = await queue.dispatch(
    (id) => ({ id, kind: 'profile-count', directory }),
    WORKER_TIMEOUT_MS,
    signal,
    undefined,
    true
  )
  return result.kind === 'profile-count' ? result.count : undefined
}

const pendingLists = new Map<string, Promise<BrowserCookieSourceSitesResult>>()
const pendingCounts = new Map<
  string,
  { controller: AbortController; waiters: PromiseSettlementWaiters<number | undefined> }
>()

function siteListKey(family: string, profile?: string): string {
  return JSON.stringify([family, profile ?? ''])
}

export function countCookieImportSourceSitesInWorker(
  { family, selectedProfile, cookiesPath }: CookieSiteSource & { selectedProfile: string },
  signal?: AbortSignal
): Promise<number | undefined> {
  if (signal?.aborted) {
    return Promise.resolve(undefined)
  }
  const list = pendingLists.get(siteListKey(family, selectedProfile))
  if (list) {
    return sharedPromiseSettlementWaiters(list)
      .wait({ signal })
      .then((result) => (result.ok ? result.sites.length : undefined))
  }
  const key = JSON.stringify([family, cookiesPath])
  let pending = pendingCounts.get(key)
  if (!pending) {
    const controller = new AbortController()
    const request = (id: number) => ({ id, kind: 'site-count' as const, family, cookiesPath })
    const run = queue
      .dispatch(request, WORKER_TIMEOUT_MS, controller.signal, undefined, true)
      .then((response) => (response.kind === 'site-count' ? response.count : undefined))
    const waiters = new PromiseSettlementWaiters(run, () => {
      if (pendingCounts.get(key)?.controller === controller) {
        pendingCounts.delete(key)
      }
    })
    pending = { controller, waiters }
    pendingCounts.set(key, pending)
  }
  const { controller, waiters } = pending
  return waiters.wait({
    signal,
    onAbandon: () => {
      if (waiters.waiterCount === 0 && !queue.isActive(controller.signal)) {
        pendingCounts.delete(key)
        controller.abort()
      }
    }
  })
}

/** A source profile's sites for the chosen-sites import, read by a worker thread. */
export function listCookieImportSourceSitesInWorker(request: {
  browserFamily: string
  browserProfile?: string
}): Promise<BrowserCookieSourceSitesResult> {
  const key = siteListKey(request.browserFamily, request.browserProfile)
  const existing = pendingLists.get(key)
  if (existing) {
    return existing
  }
  const run = queue
    .dispatch((id) => ({ ...request, id, kind: 'list' }), WORKER_TIMEOUT_MS)
    .then(
      (response) =>
        response.kind === 'list'
          ? response.result
          : { ok: false as const, reason: 'Unexpected cookie worker response' },
      (error: unknown) => ({
        ok: false as const,
        reason: errorMessage(error)
      })
    )
    .finally(() => {
      pendingLists.delete(key)
    })
  pendingLists.set(key, run)
  return run
}
