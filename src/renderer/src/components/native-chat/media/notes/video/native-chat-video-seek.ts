// Where the playback bar puts the video, for a drag or a key, and where its ticks sit.
import { nativeChatSnapVideoTime, NATIVE_CHAT_VIDEO_SNAP_SECONDS } from './native-chat-video-frames'

/** The slider thumb's width: its centre, and so each tick, runs from half of it in from either end. */
const THUMB_PX = 16
/** A drag that lands this many pixels from a tick lands on its frame. */
const TICK_SNAP_PX = 6
/** A drag snaps to a noted frame from at most this far, however long the video: on a long one a
 *  tick's reach would otherwise cover many seconds of frames a person may want. */
export const NATIVE_CHAT_VIDEO_SNAP_MAX_SECONDS = 0.5

/** How close, in seconds, a pointer seek must come to a noted frame to land on it: a tick's reach
 *  on the slider, or one frame, whichever is more, and never more than half a second. Keys never
 *  snap: a step away from a noted frame must leave it. */
function nativeChatVideoSnapTolerance(duration: number, trackPx: number): number {
  const travel = trackPx - THUMB_PX
  const perPixel = travel > 0 && duration > 0 ? duration / travel : 0
  return Math.min(
    NATIVE_CHAT_VIDEO_SNAP_MAX_SECONDS,
    Math.max(NATIVE_CHAT_VIDEO_SNAP_SECONDS, perPixel * TICK_SNAP_PX)
  )
}

/** Where a pointer drag to `to` puts the playhead: on a noted frame within a tick's reach of it
 *  (see the tolerance above), otherwise where it was dragged. */
export function nativeChatVideoDragTarget(
  to: number,
  noteTimes: readonly number[],
  duration: number,
  trackPx: number
): number {
  return nativeChatSnapVideoTime(to, noteTimes, nativeChatVideoSnapTolerance(duration, trackPx))
}

/** Where a key moves the playhead: ←/→ (and ↑/↓) a second, with Shift a tenth; Page keys ten
 *  seconds; Home and End the ends; never onto a noted frame it didn't reach. It steps from the
 *  video's own time when there is one, so a key pressed again before the bar redraws goes on from
 *  the last step, not from the time shown. Null for any other key. */
export function nativeChatVideoKeyTarget({
  key,
  shift,
  videoTime,
  shownTime,
  duration
}: {
  key: string
  shift: boolean
  videoTime: number | undefined
  shownTime: number
  duration: number
}): number | null {
  if (!Number.isFinite(duration) || duration <= 0) {
    return null
  }
  const time =
    videoTime !== undefined && Number.isFinite(videoTime)
      ? videoTime
      : Number.isFinite(shownTime)
        ? shownTime
        : 0
  const step = shift ? 0.1 : 1
  const moves: Record<string, number> = {
    ArrowLeft: time - step,
    ArrowDown: time - step,
    ArrowRight: time + step,
    ArrowUp: time + step,
    PageDown: time - 10,
    PageUp: time + 10,
    Home: 0,
    End: duration
  }
  const to = moves[key]
  return to === undefined ? null : Math.min(duration, Math.max(0, to))
}

/** Where ← / → on the focused video player moves the playhead (1 s, or 0.1 s with Shift), clamped
 *  to [0, duration]; null for other keys or an unknown length. */
export function nativeChatVideoArrowKeyTarget({
  key,
  shift,
  videoTime,
  shownTime,
  duration
}: {
  key: string
  shift: boolean
  videoTime: number | undefined
  shownTime: number
  duration: number
}): number | null {
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') {
    return null
  }
  return nativeChatVideoKeyTarget({ key, shift, videoTime, shownTime, duration })
}

/** Where a tick sits: on the thumb's centre at that time. */
export function nativeChatVideoTickLeft(at: number, duration: number): string {
  const fraction = Math.min(1, Math.max(0, at / duration))
  return `calc(${THUMB_PX / 2}px + (100% - ${THUMB_PX}px) * ${fraction})`
}
