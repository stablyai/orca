// SourceBuffer update waiting, buffered range queries, and keyframe-aligned proactive/quota eviction.

import type { Mp4Segment } from '../../../../src/shared/file-preview/mp4/mp4-movie-parser'

const BEHIND_EVICT_SEC = 10
const EVICT_HYSTERESIS_SEC = 2
const FUTURE_EVICT_MARGIN_SEC = 11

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

type BufferedLike = { readonly buffered: Pick<TimeRanges, 'length' | 'start' | 'end'> }
type UpdatingSourceBufferLike = Pick<
  SourceBuffer,
  'updating' | 'addEventListener' | 'removeEventListener'
>

/** Resolves the next segment index to fetch after a seek (or realigns behind a buffered range). */
export function resolveSeekSegmentIndex(
  segments: readonly Mp4Segment[],
  sb: BufferedLike,
  currentTime: number,
  lastAppendedSegIndex: number
): number {
  const ahead = bufferedAheadOf(sb, currentTime)
  if (ahead > 0.25) {
    const bufferedEnd = currentTime + ahead
    const next = segments.findIndex((s) => s.endSec > bufferedEnd + 0.05)
    if (next === -1) {
      return segments.length
    }
    const seg = segments[next]!
    const contiguous =
      seg.startSec <= bufferedEnd + 0.05 &&
      (seg.startsWithKeyframe || next === lastAppendedSegIndex + 1)
    return contiguous ? next : seg.keyframeSegmentIndex
  }
  const target = segments.find((s, i) => currentTime < s.endSec || i === segments.length - 1)
  return target?.keyframeSegmentIndex ?? 0
}

export function endMediaSourceWhenIdle(
  mediaSource: MediaSource,
  sb: SourceBuffer,
  signal: AbortSignal,
  shouldEnd: () => boolean
): void {
  void (async () => {
    while (sb.updating) {
      await waitSourceBufferUpdate(sb, signal)
    }
    if (shouldEnd()) {
      endMediaSourceIfOpen(mediaSource, sb)
    }
  })().catch(() => {})
}

export function hasRemovedBufferedRanges(event: Event): boolean {
  const removed: unknown = Reflect.get(event, 'removedRanges')
  if (typeof removed !== 'object' || removed === null) {
    return false
  }
  const len: unknown = Reflect.get(removed, 'length')
  return typeof len === 'number' && len > 0
}

export function endMediaSourceIfOpen(mediaSource: MediaSource, sb: SourceBuffer): void {
  if (mediaSource.readyState === 'open' && !sb.updating) {
    try {
      mediaSource.endOfStream()
    } catch {
      // Ignore endOfStream races during concurrent seek/close.
    }
  }
}

/** Binds paired MediaSource/HTMLMediaElement/document listeners and returns a single unbind fn. */
export function bindMediaStreamListeners(
  mediaSource: MediaSource,
  media: HTMLMediaElement,
  handlers: {
    onSourceOpen: () => void
    onStartStreaming: () => void
    onEndStreaming: () => void
    onActivity: () => void
    onSeeking: () => void
    onVisibility: () => void
  }
): () => void {
  mediaSource.addEventListener('sourceopen', handlers.onSourceOpen)
  mediaSource.addEventListener('startstreaming', handlers.onStartStreaming)
  mediaSource.addEventListener('endstreaming', handlers.onEndStreaming)
  media.addEventListener('play', handlers.onActivity)
  media.addEventListener('timeupdate', handlers.onActivity)
  media.addEventListener('seeking', handlers.onSeeking)
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handlers.onVisibility)
  }
  return () => {
    mediaSource.removeEventListener('sourceopen', handlers.onSourceOpen)
    mediaSource.removeEventListener('startstreaming', handlers.onStartStreaming)
    mediaSource.removeEventListener('endstreaming', handlers.onEndStreaming)
    media.removeEventListener('play', handlers.onActivity)
    media.removeEventListener('timeupdate', handlers.onActivity)
    media.removeEventListener('seeking', handlers.onSeeking)
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handlers.onVisibility)
    }
  }
}

/** Returns a keyframe-aligned behind-eviction cutoff that never removes the playhead's active GOP. */
export function keyframeAlignedEvictEnd(
  segments: readonly Mp4Segment[],
  currentTime: number,
  behindMargin: number
): number {
  const playheadSeg =
    segments.find((s, i) => currentTime < s.endSec || i === segments.length - 1) ?? segments[0]
  if (!playheadSeg) {
    return 0
  }
  const playheadGopStart = segments[playheadSeg.keyframeSegmentIndex]!.startSec
  const cap = Math.min(Math.max(0, currentTime - behindMargin), playheadGopStart)
  if (cap <= 0.01) {
    return 0
  }
  let best = 0
  for (const seg of segments) {
    if (seg.startsWithKeyframe && seg.startSec <= cap + 0.001) {
      best = seg.startSec
    } else if (seg.startSec > cap + 0.001) {
      break
    }
  }
  return best > 0.01 ? best - 0.001 : 0
}

function keyframeAlignedFutureStart(
  segments: readonly Mp4Segment[],
  minTime: number
): number | null {
  for (const seg of segments) {
    if (seg.startsWithKeyframe && seg.startSec >= minTime) {
      return seg.startSec
    }
  }
  return null
}

export function waitSourceBufferUpdate(
  sb: UpdatingSourceBufferLike,
  signal: AbortSignal
): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new Error('Media stream aborted.'))
  }
  if (!sb.updating) {
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const cleanup = (): void => {
      sb.removeEventListener('updateend', onEnd)
      sb.removeEventListener('error', onErr)
      signal.removeEventListener('abort', onAbort)
    }
    const onEnd = (): void => {
      cleanup()
      resolve()
    }
    const onErr = (): void => {
      cleanup()
      reject(new Error('SourceBuffer update failed.'))
    }
    const onAbort = (): void => {
      cleanup()
      reject(new Error('Media stream aborted.'))
    }
    sb.addEventListener('updateend', onEnd)
    sb.addEventListener('error', onErr)
    signal.addEventListener('abort', onAbort)
  })
}

export function bufferedAheadOf(sb: BufferedLike | null, time: number): number {
  if (!sb) {
    return 0
  }
  for (let i = 0; i < sb.buffered.length; i += 1) {
    const start = sb.buffered.start(i)
    const end = sb.buffered.end(i)
    // Allow 250ms start tolerance only at t≈0 for B-frame first-PTS offsets; mid-timeline seeks need tight bounds.
    const startTolerance = time < 0.25 && start < 0.25 ? 0.25 : 0.05
    if (time >= start - startTolerance && time <= end + 0.05) {
      return Math.max(0, end - time)
    }
  }
  return 0
}

async function evictBufferedMemory(
  sb: SourceBuffer,
  segments: readonly Mp4Segment[],
  currentTime: number,
  aggressive: boolean,
  signal: AbortSignal,
  isClosed: () => boolean
): Promise<boolean> {
  if (isClosed() || sb.buffered.length === 0) {
    return false
  }
  let evicted = false
  const behindMargin = aggressive ? 2 : BEHIND_EVICT_SEC
  const behindTarget = keyframeAlignedEvictEnd(segments, currentTime, behindMargin)
  const triggerAt = aggressive ? behindTarget : Math.max(0, behindTarget - EVICT_HYSTERESIS_SEC)
  if (behindTarget > 0 && sb.buffered.start(0) < triggerAt) {
    sb.remove(0, behindTarget)
    await waitSourceBufferUpdate(sb, signal)
    evicted = true
  }
  if (aggressive && !isClosed() && sb.buffered.length > 0) {
    // Also reclaim disjoint future ranges left behind after a backward seek, aligned to a keyframe.
    const lastEnd = sb.buffered.end(sb.buffered.length - 1)
    const futureCutoff = keyframeAlignedFutureStart(segments, currentTime + FUTURE_EVICT_MARGIN_SEC)
    if (futureCutoff !== null && lastEnd > futureCutoff) {
      sb.remove(futureCutoff, lastEnd)
      await waitSourceBufferUpdate(sb, signal)
      evicted = true
    }
  }
  return evicted
}

export async function appendWithQuotaEviction(args: {
  sb: SourceBuffer
  segments: readonly Mp4Segment[]
  bytes: Uint8Array<ArrayBuffer>
  media: HTMLMediaElement
  signal: AbortSignal
  fetchSignal?: AbortSignal
  isClosed: () => boolean
  allowProactiveEvict?: boolean
}): Promise<boolean> {
  const {
    sb,
    segments,
    bytes,
    media,
    signal,
    fetchSignal,
    isClosed,
    allowProactiveEvict = false
  } = args
  let evicted = false
  if (allowProactiveEvict && !isClosed() && !fetchSignal?.aborted) {
    await waitSourceBufferUpdate(sb, signal)
    if (!isClosed() && !fetchSignal?.aborted) {
      evicted = await evictBufferedMemory(sb, segments, media.currentTime, false, signal, isClosed)
    }
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (isClosed() || fetchSignal?.aborted) {
      return evicted
    }
    await waitSourceBufferUpdate(sb, signal)
    if (isClosed() || fetchSignal?.aborted) {
      return evicted
    }
    try {
      sb.appendBuffer(bytes)
      await waitSourceBufferUpdate(sb, signal)
      return evicted
    } catch (error: unknown) {
      const isQuota = error instanceof DOMException && error.name === 'QuotaExceededError'
      if (!isQuota || attempt > 0) {
        throw error
      }
      const freed = await evictBufferedMemory(
        sb,
        segments,
        media.currentTime,
        true,
        signal,
        isClosed
      )
      evicted = evicted || freed
      if (!freed) {
        throw error
      }
    }
  }
  return evicted
}
