// Runs tiled screenshot decoding, stitching, and PNG encoding on a worker thread off Electron main.
import type { TransferListItem, Worker } from 'node:worker_threads'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import { WorkerThreadRequestQueue } from '../../../worker-threads/worker-thread-request-queue'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'
import type {
  ScreenshotStitchOutputFormat,
  ScreenshotStitchPlan,
  ScreenshotStitchWorkerRequest,
  ScreenshotStitchWorkerResponse
} from './cdp-screenshot-stitch-worker-protocol'

const WORKER_FILENAME = 'cdp-screenshot-stitch-worker-entry.js'
const WORKER_TIMEOUT_MS = 30_000
const IDLE_TEARDOWN_MS = 10_000

function createWorker(): Worker {
  const path = resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_FILENAME)
  return spawnWorkerThread(path, { name: 'orca-screenshot-stitch' })
}

function toStandaloneBytes(tile: Uint8Array): Uint8Array {
  // Node pools small Buffers onto a shared slab; copy only those so every tile transfers safely.
  if (
    tile.buffer instanceof ArrayBuffer &&
    tile.byteOffset === 0 &&
    tile.byteLength > 0 &&
    tile.byteLength === tile.buffer.byteLength
  ) {
    return tile
  }
  const copy = new Uint8Array(tile.byteLength)
  copy.set(tile)
  return copy
}

function collectTileTransferList(request: ScreenshotStitchWorkerRequest): TransferListItem[] {
  const buffers = new Set<ArrayBuffer>()
  for (const row of request.tiles) {
    for (const tile of row) {
      if (
        tile.buffer instanceof ArrayBuffer &&
        tile.byteOffset === 0 &&
        tile.byteLength > 0 &&
        tile.byteLength === tile.buffer.byteLength
      ) {
        buffers.add(tile.buffer)
      }
    }
  }
  return [...buffers]
}

let queue: WorkerThreadRequestQueue<
  ScreenshotStitchWorkerRequest,
  ScreenshotStitchWorkerResponse
> | null = null

export async function stitchScreenshotTilesViaWorker(
  plan: ScreenshotStitchPlan,
  tiles: Uint8Array[][],
  outputFormat: ScreenshotStitchOutputFormat,
  timeoutMs = WORKER_TIMEOUT_MS
): Promise<{
  format: ScreenshotStitchOutputFormat
  width: number
  height: number
  bytes: Uint8Array
}> {
  queue ??= new WorkerThreadRequestQueue({
    factory: createWorker,
    idleTeardownMs: IDLE_TEARDOWN_MS,
    maxConsecutiveDeaths: 3,
    getTransferList: collectTileTransferList,
    deadlineIncludesQueue: true,
    createUnavailableError: (message) => new Error(`Screenshot stitcher unavailable: ${message}`),
    describeTimeout: (ms) => `Screenshot stitching timed out after ${ms / 1000}s`,
    describeExit: (code) => `Screenshot stitcher exited with code ${code}`,
    describeCrashLoop: (error) => `Screenshot stitcher crashed repeatedly: ${error}`,
    onUnavailable: (error) => console.warn('[browser] screenshot stitch worker unavailable:', error)
  })
  const transferableTiles = tiles.map((row) => row.map(toStandaloneBytes))
  const response = await queue.dispatch(
    (id) => ({ id, plan, tiles: transferableTiles, outputFormat }),
    timeoutMs
  )
  if (!response.ok) {
    throw new Error(response.error)
  }
  return {
    format: response.format,
    width: response.width,
    height: response.height,
    bytes: response.bytes
  }
}
