import { translate } from '../../i18n/mobile-i18n'

export const noPlayableBufferError = () =>
  new Error(
    translate('files.fileMediaPreview.noPlayableBuffer', 'Unable to buffer this MP4 video.')
  )

export function mediaSourceConstructor(): typeof MediaSource | undefined {
  const globals: { ManagedMediaSource?: typeof MediaSource; MediaSource?: typeof MediaSource } =
    globalThis
  return globals.ManagedMediaSource ?? globals.MediaSource
}

export function findBufferedEnd(
  ranges: TimeRanges,
  time: number,
  tolerance = 0
): number | undefined {
  for (let i = 0; i < ranges.length; i += 1) {
    if (ranges.start(i) <= time + tolerance && ranges.end(i) >= time) {
      return ranges.end(i)
    }
  }
}

export function canContinueBufferedSeek(
  ranges: TimeRanges,
  cursorEnd: number | undefined,
  target: number,
  lookahead: number
): boolean {
  const activeEnd = cursorEnd === undefined ? undefined : findBufferedEnd(ranges, cursorEnd)
  const targetEnd = findBufferedEnd(ranges, target)
  return (
    activeEnd !== undefined &&
    (targetEnd === activeEnd ||
      (targetEnd === undefined && target >= activeEnd && target - activeEnd <= lookahead))
  )
}

export function findPlaybackProgress(
  ranges: TimeRanges,
  target: number,
  prerollStart: number | undefined,
  cursorEnd: number | undefined,
  lookahead: number
): number | undefined {
  const end = findBufferedEnd(ranges, target)
  if (end !== undefined) {
    return end
  }
  if (prerollStart !== undefined) {
    return findBufferedEnd(ranges, prerollStart, 0.05)
  }
  if (cursorEnd !== undefined && target > cursorEnd && target - cursorEnd <= lookahead) {
    return findBufferedEnd(ranges, cursorEnd)
  }
}

export function removedVideoRanges(event: Event, playhead: number, trimmingFrom: number) {
  const ranges: { start: number; end: number }[] = []
  if ('removedRanges' in event && event.removedRanges instanceof TimeRanges) {
    for (let i = 0; i < event.removedRanges.length; i += 1) {
      const start = event.removedRanges.start(i)
      const end = Math.min(event.removedRanges.end(i), trimmingFrom)
      if (end > Math.max(start, playhead)) {
        ranges.push({ start, end })
      }
    }
  }
  return ranges
}

export async function appendVideoSegment(
  buffer: SourceBuffer,
  append: () => Promise<void>,
  remove: (end: number) => Promise<void>,
  reclaimBefore: () => number,
  isCurrent: () => boolean
): Promise<void> {
  try {
    await append()
  } catch (error) {
    if (!isCurrent()) {
      return
    }
    const cutoff = reclaimBefore()
    if (
      !(error instanceof DOMException) ||
      error.name !== 'QuotaExceededError' ||
      !buffer.buffered.length ||
      buffer.buffered.start(0) >= cutoff
    ) {
      throw error
    }
    await remove(cutoff)
    if (isCurrent()) {
      await append()
    }
  }
}

export function waitForMediaEvent(
  target: EventTarget,
  event: string,
  signal: AbortSignal,
  errors: EventTarget = target
): Promise<void> {
  signal.throwIfAborted()
  const listeners = new AbortController()
  return new Promise<void>((resolve, reject) => {
    const options = { signal: listeners.signal }
    target.addEventListener(event, () => resolve(), options)
    errors.addEventListener('error', () => reject(noPlayableBufferError()), options)
    signal.addEventListener('abort', () => reject(signal.reason), options)
  }).finally(() => listeners.abort())
}
