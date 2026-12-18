import { existsSync } from 'node:fs'
import type { Worker } from 'node:worker_threads'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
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
          return
        }
        clearTimeout(call.timer)
        this.pending.delete(response.id)
        call.resolve(response.names)
        if (this.pending.size === 0) {
          this.host.scheduleIdleTeardown()
        }
      },
      onError: () => this.dispose(),
      onExit: () => this.dispose(),
      onUnavailable: () => {}
    })
  }

  read(dir: string): Promise<Map<string, string> | null> {
    if (this.pending.size >= MAX_PENDING_LISTINGS) {
      return Promise.resolve(null)
    }
    const worker = this.host.ensure()
    if (!worker) {
      return Promise.resolve(null)
    }
    this.host.clearIdleTimer()
    const id = this.nextId++
    return new Promise((resolve) => {
      // Keep plain-Node CLI invocations alive until their listings settle.
      const timer = setTimeout(() => this.dispose(), REQUEST_TIMEOUT_MS)
      this.pending.set(id, { resolve, timer })
      const request: DetectionDirectoryRequest = { id, dir }
      try {
        worker.postMessage(request)
      } catch {
        this.dispose()
      }
    })
  }

  dispose(): void {
    this.host.destroy()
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
    const started = performance.now()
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
    const remaining = REQUEST_TIMEOUT_MS - (performance.now() - started)
    if (remaining <= 0) {
      return null
    }
    client ??= new DetectionDirectoryWorkerClient()
    return await withTimeout(client.read(dir), remaining, null)
  } finally {
    listings--
  }
}
