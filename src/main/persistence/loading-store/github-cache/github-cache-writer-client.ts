import type { Worker } from 'node:worker_threads'
import type { KeyedJsonRow } from '../../../sqlite/row-cache/keyed-json-row-plan'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import { WorkerThreadRequestQueue } from '../../../worker-threads/worker-thread-request-queue'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'
import type {
  GitHubCacheWriterRequest,
  GitHubCacheWriterResponse
} from './github-cache-writer-protocol'

const WORKER_FILENAME = 'github-cache-writer-worker-entry.js'
// Saves run every few minutes; the thread is gone between them.
const IDLE_TEARDOWN_MS = 30_000
const WRITE_TIMEOUT_MS = 60_000

/** A failed off-main save; `busy` backs off quietly, anything else is logged. */
export class GitHubCacheWriteError extends Error {
  constructor(
    message: string,
    readonly busy: boolean
  ) {
    super(message)
    this.name = 'GitHubCacheWriteError'
  }
}

let queue: WorkerThreadRequestQueue<GitHubCacheWriterRequest, GitHubCacheWriterResponse> | null =
  null

function createWorker(): Worker {
  return spawnWorkerThread(
    resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_FILENAME),
    { name: 'orca-github-cache-writer' }
  )
}

function getQueue(): NonNullable<typeof queue> {
  queue ??= new WorkerThreadRequestQueue({
    factory: createWorker,
    idleTeardownMs: IDLE_TEARDOWN_MS,
    maxConsecutiveDeaths: 3,
    // A timed-out commit may still hold the file; never start a second writer beside it.
    awaitRetirement: true,
    createUnavailableError: (message) =>
      new GitHubCacheWriteError(`GitHub cache writer unavailable: ${message}`, false),
    describeTimeout: (timeoutMs) => `GitHub cache write timed out after ${timeoutMs}ms`,
    describeExit: (code) => `GitHub cache writer exited with code ${code}`,
    describeCrashLoop: (error) => `GitHub cache writer crashed repeatedly: ${error}`,
    onUnavailable: (error) => console.warn('[persistence] GitHub cache writer unavailable:', error)
  })
  return queue
}

/** Commits the rows on the writer thread; rejects with GitHubCacheWriteError on failure. */
export async function writeGitHubCacheRowsOffMain(
  dataFile: string,
  rows: KeyedJsonRow[],
  options: { busyTimeoutMs: number; importedLegacyFileHash: string | null }
): Promise<void> {
  const response = await getQueue().dispatch(
    (id) => ({ id, dataFile, rows, ...options }),
    WRITE_TIMEOUT_MS
  )
  if (!response.ok) {
    throw new GitHubCacheWriteError(response.error, response.busy)
  }
}

/** Resolves once a terminated writer has exited: a timed-out commit may hold the file until then. */
export async function githubCacheWriterRetired(): Promise<void> {
  await queue?.retired().catch(() => {})
}
