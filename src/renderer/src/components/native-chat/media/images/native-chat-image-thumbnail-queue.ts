import {
  computeThumbnailDrawPlan,
  drawThumbnail,
  formatThumbnailGeometryKey,
  hashThumbnailSourceFallback,
  inspectRasterBlobForThumbnailDetails,
  shouldContainCoverThumbnail,
  type ThumbnailDrawResult,
  type ThumbnailGeometry
} from './native-chat-image-thumbnail-codec'
import type {
  ThumbnailDrawJob,
  ThumbnailHashJob,
  ThumbnailWorkerRequest,
  ThumbnailWorkerResponse
} from './native-chat-image-thumbnail.worker'

const MAX_CONCURRENT_DECODES = 2
const MAX_CONCURRENT_DIGESTS = 1
const THUMBNAIL_WORKER_IDLE_MS = 5_000
// Far beyond a slow computer; a worker that never answers would hold every slot.
const THUMBNAIL_WORKER_TIMEOUT_MS = 30_000

function createCancellableSlotQueue(maxConcurrent: number) {
  const queued = new Set<() => void>()
  let active = 0
  return {
    acquire: (signal: AbortSignal): Promise<boolean> => {
      if (signal.aborted) {
        return Promise.resolve(false)
      }
      if (active < maxConcurrent) {
        active += 1
        return Promise.resolve(true)
      }
      return new Promise<boolean>((resolve) => {
        const finish = (granted: boolean): void => {
          queued.delete(grant)
          signal.removeEventListener('abort', onAbort)
          resolve(granted)
        }
        const grant = (): void => {
          if (signal.aborted) {
            finish(false)
            return
          }
          active += 1
          finish(true)
        }
        const onAbort = (): void => finish(false)
        queued.add(grant)
        signal.addEventListener('abort', onAbort, { once: true })
      })
    },
    release: (): void => {
      active = Math.max(0, active - 1)
      while (active < maxConcurrent && queued.size > 0) {
        queued.values().next().value?.()
      }
    }
  }
}

const decodeQueue = createCancellableSlotQueue(MAX_CONCURRENT_DECODES)
const digestQueue = createCancellableSlotQueue(MAX_CONCURRENT_DIGESTS)

export const acquireThumbnailDecodeSlot = decodeQueue.acquire
export const releaseThumbnailDecodeSlot = decodeQueue.release

let thumbnailWorker: Worker | null = null
let thumbnailWorkerIdleTimer: ReturnType<typeof setTimeout> | null = null
let nextWorkerRequestId = 1
const thumbnailWorkerPending = new Map<
  number,
  (result: ThumbnailWorkerResponse['result']) => void
>()

function disposeThumbnailWorker(): void {
  if (thumbnailWorkerIdleTimer !== null) {
    clearTimeout(thumbnailWorkerIdleTimer)
    thumbnailWorkerIdleTimer = null
  }
  const worker = thumbnailWorker
  thumbnailWorker = null
  worker?.terminate()
  for (const resolve of thumbnailWorkerPending.values()) {
    resolve(null)
  }
  thumbnailWorkerPending.clear()
}

function scheduleThumbnailWorkerIdleCleanup(): void {
  if (thumbnailWorkerIdleTimer !== null) {
    clearTimeout(thumbnailWorkerIdleTimer)
  }
  if (thumbnailWorkerPending.size > 0 || !thumbnailWorker) {
    return
  }
  thumbnailWorkerIdleTimer = setTimeout(() => {
    thumbnailWorkerIdleTimer = null
    if (thumbnailWorkerPending.size === 0) {
      disposeThumbnailWorker()
    }
  }, THUMBNAIL_WORKER_IDLE_MS)
  thumbnailWorkerIdleTimer.unref?.()
}

function getOrCreateThumbnailWorker(): Worker | null {
  if (thumbnailWorker) {
    return thumbnailWorker
  }
  if (typeof Worker !== 'function') {
    return null
  }
  try {
    const worker = new Worker(new URL('./native-chat-image-thumbnail.worker.ts', import.meta.url), {
      type: 'module'
    })
    worker.onmessage = ({ data }: MessageEvent<ThumbnailWorkerResponse>) => {
      const resolve = thumbnailWorkerPending.get(data.id)
      if (resolve) {
        thumbnailWorkerPending.delete(data.id)
        resolve(data.result)
      }
      scheduleThumbnailWorkerIdleCleanup()
    }
    worker.onerror = () => {
      disposeThumbnailWorker()
    }
    thumbnailWorker = worker
    return worker
  } catch {
    return null
  }
}

function runInThumbnailWorker(job: ThumbnailHashJob, signal: AbortSignal): Promise<string | null>
function runInThumbnailWorker(job: ThumbnailDrawJob): Promise<ThumbnailDrawResult | null>
function runInThumbnailWorker(
  job: ThumbnailWorkerRequest['job'],
  signal?: AbortSignal
): Promise<ThumbnailWorkerResponse['result']> {
  const worker = getOrCreateThumbnailWorker()
  if (!worker) {
    return Promise.resolve(null)
  }
  if (thumbnailWorkerIdleTimer !== null) {
    clearTimeout(thumbnailWorkerIdleTimer)
    thumbnailWorkerIdleTimer = null
  }
  return new Promise((resolve) => {
    const id = nextWorkerRequestId
    nextWorkerRequestId += 1
    // Ends an abandoned hash, unless others still need the worker: then its slot waits for the reply.
    const onAbort = (): void => {
      if (thumbnailWorkerPending.size === 1) {
        disposeThumbnailWorker()
      }
    }
    const deadline = setTimeout(disposeThumbnailWorker, THUMBNAIL_WORKER_TIMEOUT_MS)
    thumbnailWorkerPending.set(id, (result) => {
      clearTimeout(deadline)
      signal?.removeEventListener('abort', onAbort)
      resolve(result)
    })
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      worker.postMessage({ id, job } satisfies ThumbnailWorkerRequest)
    } catch {
      disposeThumbnailWorker()
    }
  })
}

async function digestDataSourceOffMainThread(
  src: string,
  signal: AbortSignal
): Promise<string | null> {
  // Yield one microtask before encoding so synchronous cancelWait() does zero work.
  await Promise.resolve()
  if (signal.aborted || !(await digestQueue.acquire(signal))) {
    return null
  }
  try {
    if (signal.aborted) {
      return null
    }
    const hex = await runInThumbnailWorker({ src }, signal)
    if (hex || signal.aborted) {
      return hex
    }
    return await hashThumbnailSourceFallback(src)
  } finally {
    digestQueue.release()
  }
}

type PendingDigest = {
  waiters: number
  abortController: AbortController
  promise: Promise<string | null>
}

const pendingDataDigests = new Map<string, PendingDigest>()

/** Prepares a compact cache key with deduplication, bounded queueing, cancellation, and off-thread hashing. */
export function prepareCompactThumbnailCacheKey(
  src: string,
  geometry: ThumbnailGeometry,
  signal: AbortSignal
): Promise<string | null> {
  const geomKey = formatThumbnailGeometryKey(geometry)
  if (!/^data:/i.test(src)) {
    return Promise.resolve(`${src}\0${geomKey}`)
  }
  if (signal.aborted) {
    return Promise.resolve(null)
  }
  let pending = pendingDataDigests.get(src)
  if (pending) {
    pending.waiters += 1
  } else {
    const abortController = new AbortController()
    const created: PendingDigest = {
      waiters: 1,
      abortController,
      promise: Promise.resolve(null)
    }
    created.promise = digestDataSourceOffMainThread(src, abortController.signal).finally(() => {
      if (pendingDataDigests.get(src) === created) {
        pendingDataDigests.delete(src)
      }
    })
    pendingDataDigests.set(src, created)
    pending = created
  }
  const activePending = pending
  let active = true
  const releaseWaiter = (): void => {
    if (!active) {
      return
    }
    active = false
    activePending.waiters = Math.max(0, activePending.waiters - 1)
    if (activePending.waiters === 0) {
      if (pendingDataDigests.get(src) === activePending) {
        pendingDataDigests.delete(src)
      }
      activePending.abortController.abort()
    }
  }
  signal.addEventListener('abort', releaseWaiter, { once: true })
  return activePending.promise.then((hex) => {
    signal.removeEventListener('abort', releaseWaiter)
    releaseWaiter()
    if (signal.aborted || !hex) {
      return null
    }
    return `data:${src.length}:${hex}\0${geomKey}`
  })
}

export type ThumbnailJobResult = {
  url: string | null
  byteSize: number
  blocked: boolean
  contain: boolean
  /** The size the browser gives an inline copy's original. */
  dimensions?: { w: number; h: number }
}

export function needsNativeChatImageInspection(src: string | undefined): src is string {
  return Boolean(src && /^(?:blob|data):/i.test(src))
}

/** Chromium decodes an image painted before all its bytes arrive inside the commit, freezing scroll. */
export function preloadImage(src: string, signal?: AbortSignal): Promise<HTMLImageElement> {
  return new Promise((resolve) => {
    const image = new Image()
    image.onload = image.onerror = () => resolve(image)
    image.src = src
    // Holding the loaded image here lets the visible one reuse it.
    signal?.addEventListener('abort', () => {
      image.src = ''
    })
  })
}

/** A null geometry checks the original without decoding or retaining a thumbnail. */
export async function generateThumbnailWithSlot(
  src: string,
  geometry: ThumbnailGeometry | null,
  signal: AbortSignal
): Promise<ThumbnailJobResult> {
  if (!(await acquireThumbnailDecodeSlot(signal))) {
    return { url: null, byteSize: 0, blocked: true, contain: false }
  }
  let validated = false
  let contain = false
  try {
    const response = await fetch(src, { signal })
    if (!response.ok || signal.aborted) {
      return { url: null, byteSize: 0, blocked: true, contain: false }
    }
    const blob = await response.blob()
    if (signal.aborted) {
      return { url: null, byteSize: 0, blocked: true, contain: false }
    }
    const inspection = await inspectRasterBlobForThumbnailDetails(blob)
    validated = inspection.status !== 'blocked'
    if (signal.aborted || !validated) {
      return { url: null, byteSize: 0, blocked: true, contain: false }
    }
    contain =
      geometry !== null &&
      geometry.crop !== 'contain' &&
      inspection.dimensions !== undefined &&
      shouldContainCoverThumbnail(
        inspection.dimensions.width,
        inspection.dimensions.height,
        geometry.targetWidth,
        geometry.targetHeight
      )
    if (!geometry || inspection.status !== 'static') {
      return { url: null, byteSize: 0, blocked: false, contain }
    }
    let dimensions: ThumbnailJobResult['dimensions']
    if (geometry.inline) {
      const { naturalWidth: w, naturalHeight: h } = await preloadImage(src, signal)
      const { width = 0, height = 0 } = inspection.dimensions ?? {}
      // A JPEG's density note can make the browser show another size: only its original fits then.
      if (signal.aborted || w * h !== width * height || !computeThumbnailDrawPlan(w, h, geometry)) {
        return { url: null, byteSize: 0, blocked: false, contain }
      }
      dimensions = { w, h }
    }
    // A browser with createImageBitmap may lack OffscreenCanvas; tiles then draw on the page.
    let drawn =
      typeof OffscreenCanvas === 'undefined' ? null : await runInThumbnailWorker({ blob, geometry })
    if (!drawn && !geometry.inline && !signal.aborted) {
      drawn = await drawThumbnail(blob, geometry)
    }
    contain = drawn?.contain ?? contain
    const thumbnail = drawn?.thumbnail
    if (!thumbnail || thumbnail.size === 0 || signal.aborted) {
      return { url: null, byteSize: 0, blocked: false, contain }
    }
    return {
      url: URL.createObjectURL(thumbnail),
      byteSize: thumbnail.size,
      blocked: false,
      contain,
      dimensions
    }
  } catch {
    return { url: null, byteSize: 0, blocked: !validated, contain }
  } finally {
    releaseThumbnailDecodeSlot()
  }
}
