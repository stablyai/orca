// SourceBuffer update waiting, buffered range queries, and keyframe-aligned proactive/quota eviction.

import type { Mp4Segment } from '../../../../src/shared/file-preview/mp4/mp4-movie-parser'
import {
  findFirstSegmentEndingAfter,
  findPlayheadSegmentIndex,
  getSegmentPtsBounds,
  keyframeAlignedEvictEnd,
  keyframeAlignedFutureStart,
  syncSegmentScanCursor,
  type KeyframePtsTrack,
  type SegmentScanCursor
} from './mobile-media-segment-cursor'
export {
  createSegmentScanCursor,
  keyframeAlignedEvictEnd,
  type SegmentScanCursor
} from './mobile-media-segment-cursor'
export {
  bindMediaStreamListeners,
  hasRemovedBufferedRanges,
  resolveMediaSourceCtor,
  type ManagedMediaSourceLike,
  type MediaSourceConstructor
} from './mobile-media-segment-probe'

const BEHIND_EVICT_SEC = 10
const EVICT_HYSTERESIS_SEC = 2
const FUTURE_EVICT_MARGIN_SEC = 11
const EVICT_GUARD_EPSILON_SEC = 1e-6

type BufferedLike = { readonly buffered: Pick<TimeRanges, 'length' | 'start' | 'end'> }
type UpdatingSourceBufferLike = Pick<
  SourceBuffer,
  'updating' | 'addEventListener' | 'removeEventListener'
>
type EvictableSourceBufferLike = BufferedLike &
  UpdatingSourceBufferLike &
  Pick<SourceBuffer, 'appendBuffer' | 'remove'>
type PlayheadMediaLike = Pick<HTMLMediaElement, 'currentTime'>

/** Resolves the next segment index to fetch after a seek (or realigns behind a buffered range). */
export function resolveSeekSegmentIndex(
  segments: readonly Mp4Segment[],
  sb: BufferedLike,
  currentTime: number,
  lastAppendedSegIndex: number,
  video?: KeyframePtsTrack | null,
  cursor?: SegmentScanCursor
): number {
  const syncedCursor = syncSegmentScanCursor(cursor, segments, video)
  const ahead = bufferedAheadOf(sb, currentTime)
  if (ahead > 0.25) {
    const bufferedEnd = currentTime + ahead
    const next = findFirstSegmentEndingAfter(segments, bufferedEnd + 0.05, video, syncedCursor)
    if (next === -1) {
      return segments.length
    }
    // B-frame reordering across a mid-GOP cut can leave a presentation gap inside lastAppendedSegIndex whose missing frames live in the next segment.
    const nextAfter = next === lastAppendedSegIndex ? segments[next + 1] : undefined
    if (
      nextAfter &&
      !nextAfter.startsWithKeyframe &&
      getSegmentPtsBounds(segments, next + 1, video, syncedCursor).start <= bufferedEnd + 0.05
    ) {
      return next + 1
    }
    const seg = segments[next]!
    const contiguous =
      getSegmentPtsBounds(segments, next, video, syncedCursor).start <= bufferedEnd + 0.05 &&
      (seg.startsWithKeyframe || next === lastAppendedSegIndex + 1)
    return contiguous ? next : seg.keyframeSegmentIndex
  }
  const targetIdx = findPlayheadSegmentIndex(segments, currentTime, video, syncedCursor)
  return targetIdx >= 0 ? segments[targetIdx]!.keyframeSegmentIndex : 0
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

export function endMediaSourceIfOpen(mediaSource: MediaSource, sb: SourceBuffer): void {
  if (mediaSource.readyState === 'open' && !sb.updating) {
    try {
      mediaSource.endOfStream()
    } catch {
      // Ignore endOfStream races during concurrent seek/close.
    }
  }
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
  sb: EvictableSourceBufferLike,
  segments: readonly Mp4Segment[],
  media: PlayheadMediaLike,
  aggressive: boolean,
  signal: AbortSignal,
  isClosed: () => boolean,
  fetchSignal?: AbortSignal,
  video?: KeyframePtsTrack | null,
  cursor?: SegmentScanCursor
): Promise<boolean> {
  if (isClosed() || fetchSignal?.aborted || sb.buffered.length === 0) {
    return false
  }
  let evicted = false
  const currentTime = media.currentTime
  const behindMargin = aggressive ? 2 : BEHIND_EVICT_SEC
  const maxBehindCap = currentTime - behindMargin
  // Upper-bound hysteresis gate: skip scanning segments entirely when no removal can be due.
  const maxTrigger = aggressive
    ? maxBehindCap + EVICT_GUARD_EPSILON_SEC
    : Math.max(0, maxBehindCap - EVICT_HYSTERESIS_SEC + EVICT_GUARD_EPSILON_SEC)
  if (maxBehindCap > 0.01 && sb.buffered.start(0) < maxTrigger) {
    const behindTarget = keyframeAlignedEvictEnd(segments, currentTime, behindMargin, video, cursor)
    const triggerAt = aggressive ? behindTarget : Math.max(0, behindTarget - EVICT_HYSTERESIS_SEC)
    if (behindTarget > 0 && sb.buffered.start(0) < triggerAt) {
      sb.remove(0, behindTarget)
      await waitSourceBufferUpdate(sb, signal)
      evicted = true
    }
  }
  if (aggressive && !isClosed() && !fetchSignal?.aborted && sb.buffered.length > 0) {
    // Re-read live playhead after awaiting behind removal so a mid-wait seek's range is never deleted.
    const lastEnd = sb.buffered.end(sb.buffered.length - 1)
    const minFutureTime = media.currentTime + FUTURE_EVICT_MARGIN_SEC
    if (lastEnd > minFutureTime) {
      const futureCutoff = keyframeAlignedFutureStart(segments, minFutureTime, video)
      if (futureCutoff !== null && lastEnd > futureCutoff) {
        sb.remove(futureCutoff, lastEnd)
        await waitSourceBufferUpdate(sb, signal)
        evicted = true
      }
    }
  }
  return evicted
}

export async function appendWithQuotaEviction(args: {
  sb: EvictableSourceBufferLike
  segments: readonly Mp4Segment[]
  video?: KeyframePtsTrack | null
  bytes: Uint8Array<ArrayBuffer>
  media: PlayheadMediaLike
  signal: AbortSignal
  fetchSignal?: AbortSignal
  isClosed: () => boolean
  allowProactiveEvict?: boolean
  onQuotaExceeded?: () => void
  cursor?: SegmentScanCursor
}): Promise<boolean> {
  const { sb, segments, video, bytes, media, signal, fetchSignal, isClosed, cursor } = args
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
      video,
      cursor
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
      args.onQuotaExceeded?.()
      const freed = await evictBufferedMemory(
        sb,
        segments,
        media,
        true,
        signal,
        isClosed,
        fetchSignal,
        video,
        cursor
      )
      evicted = evicted || freed
      if (!freed) {
        throw error
      }
    }
  }
  return evicted
}
