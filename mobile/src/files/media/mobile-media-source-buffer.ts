// SourceBuffer update waiting, buffered range queries, and keyframe-aligned proactive/quota eviction.

import type { Mp4Segment, Mp4Track } from '../../../../src/shared/file-preview/mp4/mp4-movie-parser'
export {
  resolveMediaSourceCtor,
  type ManagedMediaSourceLike,
  type MediaSourceConstructor
} from './mobile-media-segment-probe'

const BEHIND_EVICT_SEC = 10
const EVICT_HYSTERESIS_SEC = 2
const FUTURE_EVICT_MARGIN_SEC = 11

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

type KeyframePtsTrack = Pick<Mp4Track, 'timescale' | 'sampleDts' | 'sampleCtts'>

function segmentPtsSec(seg: Mp4Segment, video?: KeyframePtsTrack | null): number {
  if (!video || seg.videoEnd <= seg.videoStart) {
    return seg.startSec
  }
  const ctts = video.sampleCtts ? video.sampleCtts[seg.videoStart]! : 0
  return (video.sampleDts[seg.videoStart]! + ctts) / video.timescale
}

/** Returns a presentation-time keyframe-aligned behind-eviction cutoff protecting the active GOP. */
export function keyframeAlignedEvictEnd(
  segments: readonly Mp4Segment[],
  currentTime: number,
  behindMargin: number,
  video?: KeyframePtsTrack | null
): number {
  const playheadSeg =
    segments.find((s, i) => currentTime < s.endSec || i === segments.length - 1) ?? segments[0]
  if (!playheadSeg) {
    return 0
  }
  const playheadGopPts = segmentPtsSec(segments[playheadSeg.keyframeSegmentIndex]!, video)
  const cap = Math.min(Math.max(0, currentTime - behindMargin), playheadGopPts)
  if (cap <= 0.01) {
    return 0
  }
  let best = 0
  for (const seg of segments) {
    if (!seg.startsWithKeyframe) {
      continue
    }
    const pts = segmentPtsSec(seg, video)
    if (pts <= cap + 0.001) {
      best = pts
    } else {
      break
    }
  }
  return best > 0.01 ? best - 0.001 : 0
}

function keyframeAlignedFutureStart(
  segments: readonly Mp4Segment[],
  minTime: number,
  video?: KeyframePtsTrack | null
): number | null {
  for (const seg of segments) {
    if (seg.startsWithKeyframe) {
      const pts = segmentPtsSec(seg, video)
      if (pts >= minTime) {
        return pts
      }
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
    const finish = (err?: Error): void => {
      sb.removeEventListener('updateend', onEnd)
      sb.removeEventListener('error', onErr)
      signal.removeEventListener('abort', onAbort)
      if (err) {
        reject(err)
      } else {
        resolve()
      }
    }
    const onEnd = (): void => finish()
    const onErr = (): void => finish(new Error('SourceBuffer update failed.'))
    const onAbort = (): void => finish(new Error('Media stream aborted.'))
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
  media: HTMLMediaElement,
  aggressive: boolean,
  signal: AbortSignal,
  isClosed: () => boolean,
  fetchSignal?: AbortSignal,
  video?: KeyframePtsTrack | null
): Promise<boolean> {
  if (isClosed() || fetchSignal?.aborted || sb.buffered.length === 0) {
    return false
  }
  let evicted = false
  const behindTarget = keyframeAlignedEvictEnd(
    segments,
    media.currentTime,
    aggressive ? 2 : BEHIND_EVICT_SEC,
    video
  )
  const triggerAt = aggressive ? behindTarget : Math.max(0, behindTarget - EVICT_HYSTERESIS_SEC)
  if (behindTarget > 0 && sb.buffered.start(0) < triggerAt) {
    sb.remove(0, behindTarget)
    await waitSourceBufferUpdate(sb, signal)
    evicted = true
  }
  if (aggressive && !isClosed() && !fetchSignal?.aborted && sb.buffered.length > 0) {
    // Re-read live playhead after awaiting behind removal so a mid-wait seek's range is never deleted.
    const lastEnd = sb.buffered.end(sb.buffered.length - 1)
    const futureCutoff = keyframeAlignedFutureStart(
      segments,
      media.currentTime + FUTURE_EVICT_MARGIN_SEC,
      video
    )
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
  video?: KeyframePtsTrack | null
  bytes: Uint8Array<ArrayBuffer>
  media: HTMLMediaElement
  signal: AbortSignal
  fetchSignal?: AbortSignal
  isClosed: () => boolean
  allowProactiveEvict?: boolean
}): Promise<boolean> {
  const { sb, segments, video, bytes, media, signal, fetchSignal, isClosed } = args
  let evicted = false
  if (args.allowProactiveEvict && !isClosed() && !fetchSignal?.aborted) {
    await waitSourceBufferUpdate(sb, signal)
    evicted = await evictBufferedMemory(
      sb,
      segments,
      media,
      false,
      signal,
      isClosed,
      fetchSignal,
      video
    )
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
        media,
        true,
        signal,
        isClosed,
        fetchSignal,
        video
      )
      evicted = evicted || freed
      if (!freed) {
        throw error
      }
    }
  }
  return evicted
}
