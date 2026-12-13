// Fixed-chunk LRU range reader & transient-retry segment fetcher.

import {
  locateMoovBox,
  type Mp4RangeReader
} from '../../../../src/shared/file-preview/mp4/mp4-boxes'
import {
  parseMp4Movie,
  planMp4Segments,
  type Mp4Movie,
  type Mp4Segment
} from '../../../../src/shared/file-preview/mp4/mp4-movie-parser'
import {
  buildFmp4InitSegment,
  buildFmp4MediaSegment,
  segmentByteSpans
} from '../../../../src/shared/file-preview/mp4/mp4-fmp4-muxer'

const MAX_CACHED_CHUNKS = 8
const MAX_CONCURRENT_CHUNKS = 2
const SEGMENT_RETRY_DELAYS_MS = [400, 1200, 2500] as const

export type ProgressiveChunkRead = (
  offset: number,
  length: number,
  signal: AbortSignal
) => Promise<Uint8Array>

export function createCachedRangeReader(
  readChunk: ProgressiveChunkRead,
  fileSize: number,
  chunkSize: number,
  initialChunk0?: Uint8Array
): { readRange: Mp4RangeReader; clear: () => void } {
  const cache = new Map<number, Uint8Array>()
  const inflight = new Map<number, { promise: Promise<Uint8Array>; signal: AbortSignal }>()
  let generation = 0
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
        return await existing.promise
      } catch (error: unknown) {
        if (!existing.signal.aborted || signal.aborted) {
          throw error
        }
        // Previous caller's seek-abort killed its shared fetch; fall through to re-fetch with ours.
      }
    }
    const offset = index * chunkSize
    const length = Math.min(chunkSize, fileSize - offset)
    const callGeneration = generation
    const entry: { promise: Promise<Uint8Array>; signal: AbortSignal } = {
      signal,
      promise: readChunk(offset, length, signal).then(
        (bytes) => {
          if (inflight.get(index) === entry) {
            inflight.delete(index)
          }
          return callGeneration === generation ? touch(index, bytes) : bytes
        },
        (error: unknown) => {
          if (inflight.get(index) === entry) {
            inflight.delete(index)
          }
          throw error
        }
      )
    }
    inflight.set(index, entry)
    return entry.promise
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
    const results = new Map<number, Uint8Array>()
    let cursor = 0
    const worker = async (): Promise<void> => {
      while (cursor < indices.length) {
        const idx = indices[cursor++]!
        results.set(idx, await getChunk(idx, signal))
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(MAX_CONCURRENT_CHUNKS, indices.length) }, worker)
    )
    const out = new Uint8Array(length)
    let written = 0
    for (const idx of indices) {
      const chunk = results.get(idx)!
      const chunkStart = idx * chunkSize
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

function findEntryForOffset(
  entries: readonly { offset: number; bytes: Uint8Array }[],
  offset: number,
  length: number
): Uint8Array | null {
  let lo = 0
  let hi = entries.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    const entry = entries[mid]!
    if (offset < entry.offset) {
      hi = mid - 1
    } else if (offset >= entry.offset + entry.bytes.byteLength) {
      lo = mid + 1
    } else {
      const rel = offset - entry.offset
      return rel + length <= entry.bytes.byteLength ? entry.bytes.subarray(rel, rel + length) : null
    }
  }
  return null
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new Error('Media stream aborted.'))
  }
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Error('Media stream aborted.'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export async function fetchSegmentBytes(
  movie: Mp4Movie,
  segment: Mp4Segment,
  sequenceNumber: number,
  readRange: Mp4RangeReader,
  signal: AbortSignal,
  retryTransient = false
): Promise<Uint8Array<ArrayBuffer>> {
  const spans = segmentByteSpans(movie, segment)
  for (let attempt = 0; ; attempt += 1) {
    try {
      const entries: { offset: number; bytes: Uint8Array }[] = []
      for (const span of spans) {
        entries.push({
          offset: span.offset,
          bytes: await readRange(span.offset, span.length, signal)
        })
      }
      return buildFmp4MediaSegment(movie, segment, sequenceNumber, (offset, length) => {
        const slice = findEntryForOffset(entries, offset, length)
        if (!slice) {
          throw new Error('Sample byte range missing from fetched segment spans.')
        }
        return slice
      })
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : ''
      const permanent =
        error instanceof DOMException ||
        msg.includes('changed') ||
        msg.includes('out of bounds') ||
        msg.includes('newer version')
      const delay = retryTransient && !permanent ? SEGMENT_RETRY_DELAYS_MS[attempt] : undefined
      if (signal.aborted || delay === undefined) {
        throw error
      }
      await sleepAbortable(delay, signal)
    }
  }
}

export type ProbedMp4Stream = {
  movie: Mp4Movie
  segments: Mp4Segment[]
  initSegment: Uint8Array<ArrayBuffer>
  firstSegment: Uint8Array<ArrayBuffer>
  reader: { readRange: Mp4RangeReader; clear: () => void }
}

/** Probes moov, checks codec support, and pre-fetches segment 0 for instant first-frame paint. */
export async function probeProgressiveMp4(args: {
  fileSize: number
  chunkSize: number
  readChunk: ProgressiveChunkRead
  initialChunk0?: Uint8Array
  signal: AbortSignal
  isTypeSupported: (mimeCodec: string) => boolean
}): Promise<ProbedMp4Stream | null> {
  const reader = createCachedRangeReader(
    args.readChunk,
    args.fileSize,
    args.chunkSize,
    args.initialChunk0
  )
  try {
    const moovBytes = await locateMoovBox(reader.readRange, args.fileSize, args.signal)
    const movie = moovBytes ? parseMp4Movie(moovBytes, args.fileSize) : null
    if (!movie || !args.isTypeSupported(movie.mimeCodec)) {
      reader.clear()
      return null
    }
    const segments = planMp4Segments(movie)
    if (segments.length === 0) {
      reader.clear()
      return null
    }
    const initSegment = buildFmp4InitSegment(movie)
    const firstSegment = await fetchSegmentBytes(
      movie,
      segments[0]!,
      1,
      reader.readRange,
      args.signal
    )
    if (args.signal.aborted) {
      reader.clear()
      return null
    }
    return { movie, segments, initSegment, firstSegment, reader }
  } catch (error: unknown) {
    reader.clear()
    throw error
  }
}
