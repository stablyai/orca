import {
  computeThumbnailDrawPlan,
  drawAndEncodeThumbnailPlan,
  formatThumbnailGeometryKey,
  hashThumbnailSourceFallback,
  inspectRasterBlobForThumbnailDetails,
  shouldContainCoverThumbnail,
  type ThumbnailGeometry
} from './native-chat-image-thumbnail-codec'

const MAX_CONCURRENT_DECODES = 2
const MAX_CONCURRENT_DIGESTS = 1
const HASH_WORKER_IDLE_MS = 5_000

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

type HashWorkerResponse = { id: number; hex: string | null }
let hashWorker: Worker | null = null
let hashWorkerIdleTimer: ReturnType<typeof setTimeout> | null = null
let nextHashRequestId = 1
const hashWorkerPending = new Map<number, (hex: string | null) => void>()

function disposeHashWorker(): void {
  if (hashWorkerIdleTimer !== null) {
    clearTimeout(hashWorkerIdleTimer)
    hashWorkerIdleTimer = null
  }
  const worker = hashWorker
  hashWorker = null
  worker?.terminate()
  for (const resolve of hashWorkerPending.values()) {
    resolve(null)
  }
  hashWorkerPending.clear()
}

function scheduleHashWorkerIdleCleanup(): void {
  if (hashWorkerIdleTimer !== null) {
    clearTimeout(hashWorkerIdleTimer)
  }
  if (hashWorkerPending.size > 0 || !hashWorker) {
    return
  }
  hashWorkerIdleTimer = setTimeout(() => {
    hashWorkerIdleTimer = null
    if (hashWorkerPending.size === 0) {
      disposeHashWorker()
    }
  }, HASH_WORKER_IDLE_MS)
  hashWorkerIdleTimer.unref?.()
}

function getOrCreateHashWorker(): Worker | null {
  if (hashWorker) {
    return hashWorker
  }
  if (typeof Worker !== 'function') {
    return null
  }
  try {
    const worker = new Worker(
      new URL('./native-chat-image-thumbnail-hash.worker.ts', import.meta.url),
      { type: 'module' }
    )
    worker.onmessage = ({ data }: MessageEvent<HashWorkerResponse>) => {
      const resolve = hashWorkerPending.get(data.id)
      if (resolve) {
        hashWorkerPending.delete(data.id)
        resolve(data.hex)
      }
      scheduleHashWorkerIdleCleanup()
    }
    worker.onerror = () => {
      disposeHashWorker()
    }
    hashWorker = worker
    return worker
  } catch {
    return null
  }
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
    const worker = getOrCreateHashWorker()
    if (worker) {
      if (hashWorkerIdleTimer !== null) {
        clearTimeout(hashWorkerIdleTimer)
        hashWorkerIdleTimer = null
      }
      const hex = await new Promise<string | null>((resolve) => {
        const id = nextHashRequestId
        nextHashRequestId += 1
        const onAbort = (): void => {
          if (hashWorkerPending.delete(id)) {
            // Last waiter canceled mid-hash: terminate the worker so abandoned work cannot pile up behind the released slot.
            disposeHashWorker()
            resolve(null)
          }
        }
        hashWorkerPending.set(id, (result) => {
          signal.removeEventListener('abort', onAbort)
          resolve(result)
        })
        signal.addEventListener('abort', onAbort, { once: true })
        try {
          worker.postMessage({ id, src })
        } catch {
          hashWorkerPending.delete(id)
          signal.removeEventListener('abort', onAbort)
          disposeHashWorker()
          resolve(null)
        }
      })
      if (hex) {
        return hex
      }
      if (signal.aborted) {
        return null
      }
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

function canGenerateThumbnail(): boolean {
  return (
    typeof createImageBitmap === 'function' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function' &&
    (typeof OffscreenCanvas !== 'undefined' || typeof document !== 'undefined')
  )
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
  let bitmap: ImageBitmap | null = null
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
    if (!geometry || inspection.status !== 'static' || !canGenerateThumbnail()) {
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
    bitmap = await createImageBitmap(blob)
    contain =
      geometry.crop !== 'contain' &&
      shouldContainCoverThumbnail(
        bitmap.width,
        bitmap.height,
        geometry.targetWidth,
        geometry.targetHeight
      )
    const plan = computeThumbnailDrawPlan(bitmap.width, bitmap.height, geometry)
    if (!plan || signal.aborted) {
      return { url: null, byteSize: 0, blocked: false, contain }
    }
    const activeBitmap = bitmap
    bitmap = null
    const thumbBlob = await drawAndEncodeThumbnailPlan(activeBitmap, plan, geometry.inline)
    if (!thumbBlob || thumbBlob.size === 0 || signal.aborted) {
      return { url: null, byteSize: 0, blocked: false, contain }
    }
    return {
      url: URL.createObjectURL(thumbBlob),
      byteSize: thumbBlob.size,
      blocked: false,
      contain,
      dimensions
    }
  } catch {
    return { url: null, byteSize: 0, blocked: !validated, contain }
  } finally {
    bitmap?.close()
    releaseThumbnailDecodeSlot()
  }
}
