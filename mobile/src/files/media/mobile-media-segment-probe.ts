// Transient-retry segment fetcher and MP4/MOV moov + segment-0 prober.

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
import { translate } from '../../i18n/mobile-i18n'
import { createCachedRangeReader, type ProgressiveChunkRead } from './mobile-media-range-cache'

export type ManagedMediaSourceLike = MediaSource & { streaming?: boolean }
export type MediaSourceConstructor = {
  new (): ManagedMediaSourceLike
  isTypeSupported(mimeType: string): boolean
}

function isMediaSourceCtor(value: unknown): value is MediaSourceConstructor {
  return typeof value === 'function' && typeof Reflect.get(value, 'isTypeSupported') === 'function'
}

export function resolveMediaSourceCtor(): MediaSourceConstructor | null {
  if (typeof window === 'undefined') {
    return null
  }
  const managed: unknown = Reflect.get(window, 'ManagedMediaSource')
  if (isMediaSourceCtor(managed)) {
    return managed
  }
  const standard: unknown = Reflect.get(window, 'MediaSource')
  return isMediaSourceCtor(standard) ? standard : null
}

export function hasRemovedBufferedRanges(event: Event): boolean {
  const removed: unknown = Reflect.get(event, 'removedRanges')
  if (typeof removed !== 'object' || removed === null) {
    return false
  }
  const len: unknown = Reflect.get(removed, 'length')
  return typeof len === 'number' && len > 0
}

/** Binds paired MediaSource/HTMLMediaElement/document listeners and returns a single unbind fn. */
export function bindMediaStreamListeners(
  mediaSource: MediaSource,
  media: HTMLMediaElement,
  h: {
    onSourceOpen: () => void
    onStartStreaming: () => void
    onEndStreaming: () => void
    onActivity: () => void
    onSeeking: () => void
    onVisibility: () => void
  }
): () => void {
  const bindings: [EventTarget, string, () => void][] = [
    [mediaSource, 'sourceopen', h.onSourceOpen],
    [mediaSource, 'startstreaming', h.onStartStreaming],
    [mediaSource, 'endstreaming', h.onEndStreaming],
    [media, 'play', h.onActivity],
    [media, 'timeupdate', h.onActivity],
    [media, 'seeking', h.onSeeking]
  ]
  if (typeof document !== 'undefined') {
    bindings.push([document, 'visibilitychange', h.onVisibility])
  }
  for (const [target, event, fn] of bindings) {
    target.addEventListener(event, fn)
  }
  return () => {
    for (const [target, event, fn] of bindings) {
      target.removeEventListener(event, fn)
    }
  }
}

const SEGMENT_RETRY_DELAYS_MS = [400, 1200, 2500] as const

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
  // A single oversized keyframe or gaps between interleaved samples can exceed the planner's soft budget.
  if (spans.reduce((sum, span) => sum + span.length, 0) > 16 * 1024 * 1024) {
    throw new Error(
      translate('files.mediaPreview.segmentTooLarge', 'Media segment exceeds the streaming limit.')
    )
  }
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
  // Scope probe reads to a child controller so a failed probe cancels sibling workers without aborting caller.
  const probeAbort = new AbortController()
  const onCallerAbort = (): void => probeAbort.abort()
  if (args.signal.aborted) {
    probeAbort.abort()
  } else {
    args.signal.addEventListener('abort', onCallerAbort, { once: true })
  }
  try {
    const moovBytes = await locateMoovBox(reader.readRange, args.fileSize, probeAbort.signal)
    const movie = moovBytes ? parseMp4Movie(moovBytes, args.fileSize) : null
    if (!movie || !args.isTypeSupported(movie.mimeCodec)) {
      probeAbort.abort()
      reader.clear()
      return null
    }
    const segments = planMp4Segments(movie)
    if (segments.length === 0) {
      probeAbort.abort()
      reader.clear()
      return null
    }
    const initSegment = buildFmp4InitSegment(movie)
    const firstSegment = await fetchSegmentBytes(
      movie,
      segments[0]!,
      1,
      reader.readRange,
      probeAbort.signal
    )
    if (probeAbort.signal.aborted) {
      reader.clear()
      return null
    }
    return { movie, segments, initSegment, firstSegment, reader }
  } catch (error: unknown) {
    probeAbort.abort()
    reader.clear()
    throw error
  } finally {
    args.signal.removeEventListener('abort', onCallerAbort)
  }
}
