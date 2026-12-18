import { existsSync } from 'node:fs'
import type { Worker } from 'node:worker_threads'
import { directoryNameKey } from './command-path-directory'
import { requestSidecarWorker } from '../../sidecar-worker/client'
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import { LazyWorkerThreadHost } from '../../worker-threads/lazy-worker-thread-host'
import type { WorkerThreadFactory } from '../../worker-threads/worker-thread-transport'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import type {
  DetectionDirectoryRequest,
  DetectionDirectoryResponse
} from './command-path-directory-worker-protocol'

const IDLE_TEARDOWN_MS = 10_000
const REQUEST_TIMEOUT_MS = 10_000
const MAX_PENDING_LISTINGS = 16

function createWorker(): Worker {
  const workerPath = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    'command-path-directory-worker-entry.js'
  )
  if (!existsSync(workerPath)) {
    throw new Error(`Detection directory worker entry not found: ${workerPath}`)
  }
  return spawnWorkerThread(workerPath, { name: 'orca-command-path-directory' })
}

/** fs.Dir can synchronously lstat unknown entry types, even during async iteration. */
export class DetectionDirectoryWorkerClient {
  private readonly host: LazyWorkerThreadHost<DetectionDirectoryResponse>
  private readonly pending = new Map<
    number,
    { resolve: (names: Map<string, string> | null) => void; timer: NodeJS.Timeout }
  >()
  private readonly expired = new Set<number>()
  private nextId = 1

  constructor(workerFactory: WorkerThreadFactory = createWorker) {
    this.host = new LazyWorkerThreadHost({
      factory: workerFactory,
      idleTeardownMs: IDLE_TEARDOWN_MS,
      awaitRetirement: true,
      isIdle: () => this.pending.size === 0,
      onMessage: (response) => {
        const call = this.pending.get(response.id)
        if (!call) {
          this.expired.delete(response.id)
          return
        }
        clearTimeout(call.timer)
        this.pending.delete(response.id)
        call.resolve(response.names)
        this.retireIfIdle()
      },
      onError: () => this.dispose(),
      onExit: () => this.dispose(),
      onUnavailable: () => {}
    })
  }

  read(
    dir: string,
    deadline = performance.now() + REQUEST_TIMEOUT_MS
  ): Promise<Map<string, string> | null> {
    if (
      this.pending.size + this.expired.size >= MAX_PENDING_LISTINGS ||
      performance.now() >= deadline
    ) {
      return Promise.resolve(null)
    }
    const worker = this.host.ensure()
    if (!worker) {
      return Promise.resolve(null)
    }
    const remaining = deadline - performance.now()
    if (remaining <= 0) {
      this.retireIfIdle()
      return Promise.resolve(null)
    }
    this.host.clearIdleTimer()
    const id = this.nextId++
    return new Promise((resolve) => {
      // Keep plain-Node CLI invocations alive until their listings settle.
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this.expired.add(id)
        resolve(null)
        this.retireIfIdle()
      }, remaining)
      this.pending.set(id, { resolve, timer })
      const request: DetectionDirectoryRequest = { id, dir }
      try {
        worker.postMessage(request)
      } catch {
        this.dispose()
      }
    })
  }

  private retireIfIdle(): void {
    if (this.pending.size > 0) {
      return
    }
    // A late fallback must not interrupt other reads with time left.
    if (this.expired.size > 0) {
      this.dispose()
    } else {
      this.host.scheduleIdleTeardown()
    }
  }

  dispose(): void {
    this.host.destroy()
    this.expired.clear()
    for (const { resolve, timer } of this.pending.values()) {
      clearTimeout(timer)
      // Failure falls back to async candidate probes, never an inline listing.
      resolve(null)
    }
    this.pending.clear()
  }
}

let client: DetectionDirectoryWorkerClient | undefined

function isDirectoryListing(names: unknown): names is string[] | null {
  return (
    names === null ||
    (Array.isArray(names) &&
      names.length <= 128 &&
      names.every(
        (name: unknown) =>
          typeof name === 'string' &&
          name !== '' &&
          name !== '.' &&
          name !== '..' &&
          !/[^\p{ASCII}]|[\0/]/u.test(name) &&
          (process.platform !== 'win32' || !name.includes('\\'))
      ))
  )
}

let listings = 0

export async function readDetectionDirectoryViaWorker(
  dir: string
): Promise<Map<string, string> | null> {
  if (listings >= MAX_PENDING_LISTINGS) {
    return null
  }
  listings++
  try {
    const deadline = performance.now() + REQUEST_TIMEOUT_MS
    const names = await requestSidecarWorker(
      'directory',
      dir,
      REQUEST_TIMEOUT_MS,
      isDirectoryListing
    )
    if (names === null) {
      return null
    }
    if (names) {
      return new Map(names.map((name) => [directoryNameKey(name), name]))
    }
    client ??= new DetectionDirectoryWorkerClient()
    return await client.read(dir, deadline)
  } finally {
    listings--
  }
}
