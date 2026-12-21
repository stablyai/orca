// Generates and caches tile-sized thumbnails for >32 MiPx static PNGs on a bounded worker thread.
import type { FileHandle } from 'node:fs/promises'
import type { Worker } from 'node:worker_threads'
import { OVERSIZED_RASTER_THUMBNAIL_MAX_EDGE_PX } from '../../shared/file-preview/raster-image-preview-limits'
import { readOversizedPngHeaderFromHandle } from './oversized-png-header'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import { WorkerThreadRequestQueue } from '../worker-threads/worker-thread-request-queue'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../worker-threads/worker-thread-entry-path'
import type {
  OversizedPngThumbnailWorkerRequest,
  OversizedPngThumbnailWorkerResponse
} from './oversized-png-thumbnail-worker-protocol'

const WORKER_FILENAME = 'oversized-png-thumbnail-worker-entry.js'
const WORKER_TIMEOUT_MS = 15_000
const IDLE_TEARDOWN_MS = 10_000
const MAX_CACHE_ENTRIES = 32
const MAX_CACHE_BYTES = 16 * 1024 * 1024
const DEFAULT_MAX_FILE_BYTES = 50 * 1024 * 1024

export type OversizedPngThumbnailDecodeFn = (request: {
  filePath: string
  maxWidth: number
  maxHeight: number
  maxFileBytes: number
}) => Promise<Buffer | null>

export type OversizedPngThumbnailCache = {
  read: (
    filePath: string,
    identity: { size: number; mtimeMs: number },
    options?: { maxEdge?: number; maxFileBytes?: number }
  ) => Promise<Buffer | null>
  clear: () => void
}

function createWorker(): Worker {
  const path = resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_FILENAME)
  return spawnWorkerThread(path, {
    name: 'orca-oversized-png-thumbnail',
    resourceLimits: { maxYoungGenerationSizeMb: 4, maxOldGenerationSizeMb: 32 }
  })
}

let workerQueue: WorkerThreadRequestQueue<
  OversizedPngThumbnailWorkerRequest,
  OversizedPngThumbnailWorkerResponse
> | null = null

export async function decodeOversizedPngThumbnailViaWorker(request: {
  filePath: string
  maxWidth: number
  maxHeight: number
  maxFileBytes: number
}): Promise<Buffer | null> {
  workerQueue ??= new WorkerThreadRequestQueue({
    factory: createWorker,
    idleTeardownMs: IDLE_TEARDOWN_MS,
    maxConsecutiveDeaths: 3,
    deadlineIncludesQueue: true,
    createUnavailableError: (message) =>
      new Error(`Oversized PNG thumbnailer unavailable: ${message}`),
    describeTimeout: (ms) => `Oversized PNG thumbnailing timed out after ${ms / 1000}s`,
    describeExit: (code) => `Oversized PNG thumbnailer exited with code ${code}`,
    describeCrashLoop: (error) => `Oversized PNG thumbnailer crashed repeatedly: ${error}`,
    onUnavailable: (error) =>
      console.warn('[media] oversized PNG thumbnail worker unavailable:', error)
  })
  try {
    const response = await workerQueue.dispatch(
      (id) => ({
        id,
        filePath: request.filePath,
        maxWidth: request.maxWidth,
        maxHeight: request.maxHeight,
        maxFileBytes: request.maxFileBytes
      }),
      WORKER_TIMEOUT_MS
    )
    if (!response.ok || !response.result) {
      return null
    }
    return Buffer.from(
      response.result.bytes.buffer,
      response.result.bytes.byteOffset,
      response.result.bytes.byteLength
    )
  } catch {
    return null
  }
}

export function createOversizedPngThumbnailCache(
  decode: OversizedPngThumbnailDecodeFn = decodeOversizedPngThumbnailViaWorker,
  limits: { maxEntries?: number; maxBytes?: number } = {}
): OversizedPngThumbnailCache {
  const maxEntries = limits.maxEntries ?? MAX_CACHE_ENTRIES
  const maxBytes = limits.maxBytes ?? MAX_CACHE_BYTES
  const entries = new Map<string, Buffer>()
  const inFlight = new Map<string, Promise<Buffer | null>>()
  let totalBytes = 0

  const evict = (): void => {
    while (entries.size > maxEntries || totalBytes > maxBytes) {
      const oldestKey = entries.keys().next().value
      if (oldestKey === undefined) {
        break
      }
      const oldest = entries.get(oldestKey)
      entries.delete(oldestKey)
      if (oldest) {
        totalBytes = Math.max(0, totalBytes - oldest.byteLength)
      }
    }
  }

  return {
    async read(filePath, identity, options = {}) {
      const maxEdge = options.maxEdge ?? OVERSIZED_RASTER_THUMBNAIL_MAX_EDGE_PX
      const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES
      const key = `${filePath}\0${identity.size}\0${identity.mtimeMs}\0${maxEdge}`
      const cached = entries.get(key)
      if (cached) {
        entries.delete(key)
        entries.set(key, cached)
        return cached
      }
      const pending = inFlight.get(key)
      if (pending) {
        return pending
      }
      const run = decode({ filePath, maxWidth: maxEdge, maxHeight: maxEdge, maxFileBytes })
        .catch(() => null)
        .then((result) => {
          if (result && result.byteLength > 0 && result.byteLength <= maxBytes) {
            const existing = entries.get(key)
            if (existing) {
              totalBytes = Math.max(0, totalBytes - existing.byteLength)
              entries.delete(key)
            }
            entries.set(key, result)
            totalBytes += result.byteLength
            evict()
          }
          return result
        })
        .finally(() => {
          if (inFlight.get(key) === run) {
            inFlight.delete(key)
          }
        })
      inFlight.set(key, run)
      return run
    },
    clear() {
      entries.clear()
      inFlight.clear()
      totalBytes = 0
    }
  }
}

const defaultCache = createOversizedPngThumbnailCache()

export function readOversizedPngThumbnail(
  filePath: string,
  identity: { size: number; mtimeMs: number },
  options?: { maxEdge?: number; maxFileBytes?: number }
): Promise<Buffer | null> {
  return defaultCache.read(filePath, identity, options)
}

/** Probes an already-opened PNG handle and returns a cached thumbnail only when >32 MiPx and <=200 MiPx. */
export async function tryReadOversizedPngThumbnailFromHandle(
  handle: FileHandle,
  filePath: string,
  stats: { size: number; mtimeMs: number },
  maxFileBytes: number,
  downscale: typeof readOversizedPngThumbnail = readOversizedPngThumbnail
): Promise<Buffer | null> {
  const oversized = await readOversizedPngHeaderFromHandle(handle, stats.size, maxFileBytes)
  if (!oversized) {
    return null
  }
  return downscale(filePath, { size: stats.size, mtimeMs: stats.mtimeMs }, { maxFileBytes })
}

export function clearOversizedPngThumbnailCacheForTests(): void {
  defaultCache.clear()
}
