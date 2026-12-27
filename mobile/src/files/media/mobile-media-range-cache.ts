// Fixed-chunk LRU range reader with reader-wide concurrency cap and signal-scoped deduplication.

import type { Mp4RangeReader } from '../../../../src/shared/file-preview/mp4/mp4-boxes'

const MAX_CACHED_CHUNKS = 8
const MAX_CONCURRENT_CHUNKS = 2

export type ProgressiveChunkRead = (
  offset: number,
  length: number,
  signal: AbortSignal
) => Promise<Uint8Array>

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new Error('Media stream aborted.'))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Error('Media stream aborted.'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

export function createCachedRangeReader(
  readChunk: ProgressiveChunkRead,
  fileSize: number,
  chunkSize: number,
  initialChunk0?: Uint8Array
): { readRange: Mp4RangeReader; clear: () => void } {
  const cache = new Map<number, Uint8Array>()
  const inflight = new Map<number, { promise: Promise<Uint8Array>; signal: AbortSignal }>()
  let generation = 0
  let activeReads = 0
  const waiters: (() => void)[] = []
  const acquireQueuedSlot = (signal: AbortSignal): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      const wake = (): void => {
        signal.removeEventListener('abort', onAbort)
        activeReads += 1
        resolve()
      }
      const onAbort = (): void => {
        const at = waiters.indexOf(wake)
        if (at !== -1) {
          waiters.splice(at, 1)
        }
        reject(new Error('Media stream aborted.'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      waiters.push(wake)
    })
  const releaseSlot = (): void => {
    activeReads -= 1
    waiters.shift()?.()
  }
  const invokeWithSlot = (fn: () => Promise<Uint8Array>): Promise<Uint8Array> => {
    try {
      return fn().finally(releaseSlot)
    } catch (error: unknown) {
      releaseSlot()
      return Promise.reject(error)
    }
  }
  const runLimited = (signal: AbortSignal, fn: () => Promise<Uint8Array>): Promise<Uint8Array> => {
    if (signal.aborted) {
      return Promise.reject(new Error('Media stream aborted.'))
    }
    if (activeReads < MAX_CONCURRENT_CHUNKS) {
      activeReads += 1
      return invokeWithSlot(fn)
    }
    return acquireQueuedSlot(signal).then(() => invokeWithSlot(fn))
  }
  const expectedChunk0Bytes = Math.min(chunkSize, fileSize)
  if (
    initialChunk0 &&
    initialChunk0.byteLength === expectedChunk0Bytes &&
    expectedChunk0Bytes > 0
  ) {
    cache.set(0, initialChunk0)
  }

  const touch = (index: number, bytes: Uint8Array): Uint8Array => {
    cache.delete(index)
    cache.set(index, bytes)
    if (cache.size > MAX_CACHED_CHUNKS) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) {
        cache.delete(oldest)
      }
    }
    return bytes
  }

  const getChunk = async (index: number, signal: AbortSignal): Promise<Uint8Array> => {
    while (true) {
      signal.throwIfAborted()
      const hit = cache.get(index)
      if (hit) {
        return touch(index, hit)
      }
      const existing = inflight.get(index)
      if (existing && !existing.signal.aborted) {
        if (existing.signal === signal) {
          return existing.promise
        }
        try {
          return await raceWithAbort(existing.promise, signal)
        } catch (error: unknown) {
          if (!existing.signal.aborted || signal.aborted) {
            throw error
          }
          // Re-enter lookup so multiple surviving joiners share one replacement fetch.
          continue
        }
      }
      const offset = index * chunkSize
      const length = Math.min(chunkSize, fileSize - offset)
      const callGeneration = generation
      const fetchOwned = (): Promise<Uint8Array> =>
        runLimited(signal, () =>
          readChunk(offset, length, signal).then((bytes) => {
            if (bytes.byteLength !== length) {
              throw new Error('Incomplete media chunk received.')
            }
            return callGeneration === generation ? touch(index, bytes) : bytes
          })
        )
      const entry: { promise: Promise<Uint8Array>; signal: AbortSignal } = {
        signal,
        promise: fetchOwned().finally(() => {
          if (inflight.get(index) === entry) {
            inflight.delete(index)
          }
        })
      }
      inflight.set(index, entry)
      return entry.promise
    }
  }

  const readRange: Mp4RangeReader = async (offset, length, signal) => {
    signal.throwIfAborted()
    if (length <= 0 || offset < 0 || offset + length > fileSize) {
      throw new Error('Requested media byte range is out of bounds.')
    }
    const firstChunk = Math.floor(offset / chunkSize)
    const lastChunk = Math.floor((offset + length - 1) / chunkSize)
    if (firstChunk === lastChunk) {
      const chunk = await getChunk(firstChunk, signal)
      const rel = offset - firstChunk * chunkSize
      return chunk.subarray(rel, rel + length)
    }
    const indices: number[] = []
    for (let idx = firstChunk; idx <= lastChunk; idx += 1) {
      indices.push(idx)
    }
    const chunks = await Promise.all(indices.map((idx) => getChunk(idx, signal)))
    const out = new Uint8Array(length)
    let written = 0
    for (let i = 0; i < indices.length; i += 1) {
      const chunk = chunks[i]!
      const chunkStart = indices[i]! * chunkSize
      const copyStart = Math.max(0, offset - chunkStart)
      const copyEnd = Math.min(chunk.byteLength, offset + length - chunkStart)
      out.set(chunk.subarray(copyStart, copyEnd), written)
      written += copyEnd - copyStart
    }
    return out
  }

  return {
    readRange,
    clear: () => {
      generation += 1
      cache.clear()
      inflight.clear()
    }
  }
}
