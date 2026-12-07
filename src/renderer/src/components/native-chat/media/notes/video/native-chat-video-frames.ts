import { NATIVE_CHAT_NOTE_MAX_FRAMES, nativeChatSameNoteFrame } from '../native-chat-media-notes'
import {
  NATIVE_CHAT_MEDIA_FRAMES_MAX_BYTES,
  reserveNativeChatMediaBytes
} from '../native-chat-media-ledger'

/** The PNG bytes of clean frames one viewer keeps at once. Each is at most the notes-image byte
 *  limit and at most nine are kept, so this is a backstop that is checked rather than assumed; the
 *  window's ledger holds every viewer's frames to the same total. */
export const NATIVE_CHAT_VIDEO_SNAPSHOTS_MAX_BYTES = NATIVE_CHAT_MEDIA_FRAMES_MAX_BYTES

/** A note's time: the playhead to the millisecond, so the same paused frame always matches. */
export function nativeChatVideoNoteTime(currentTime: number): number {
  return Math.round(currentTime * 1000) / 1000
}

/** The same rule the hand-off groups notes by, so a frame captured for a note is the one drawn. */
export function nativeChatSameVideoFrame(a: number | undefined, b: number | undefined): boolean {
  return a !== undefined && b !== undefined && nativeChatSameNoteFrame(a, b)
}

/** A seek this close to a noted frame lands on it: about one frame of a 30 fps video. */
export const NATIVE_CHAT_VIDEO_SNAP_SECONDS = 1 / 30

/** `time`, or the nearest noted frame within `tolerance` of it, so scrubbing back to a note's tick
 *  shows its marks and a new mark there joins that frame rather than starting one beside it. */
export function nativeChatSnapVideoTime(
  time: number,
  noteTimes: readonly number[],
  tolerance: number = NATIVE_CHAT_VIDEO_SNAP_SECONDS
): number {
  let best = time
  let distance = tolerance
  for (const at of noteTimes) {
    const gap = Math.abs(at - time)
    if (gap <= distance) {
      best = at
      distance = gap
    }
  }
  return best
}

export type NativeChatVideoSnapshot = { time: number; png: Blob; width: number; height: number }

/** The clean frames captured for a video's notes: each frame once, before any mark is drawn on it.
 *  Kept: every frame a note (added or still being written) is on, plus the last one captured. */
export class NativeChatVideoSnapshots {
  private readonly frames: NativeChatVideoSnapshot[] = []
  /** This viewer's share of the window's media ledger: exactly the bytes of the frames it keeps. */
  private reservation: (() => void) | null = null
  /** The viewer has closed. */
  private left = false
  /** Hand-offs reading these frames now. */
  private holds = 0

  find(time: number): NativeChatVideoSnapshot | undefined {
    return this.frames.find((frame) => nativeChatSameVideoFrame(frame.time, time))
  }

  /** Keeps `snapshot` and drops frames no note uses, except the newest. False, keeping nothing new,
   *  when the frames notes use (here, or in the window's ledger) would leave no room for it; a
   *  frame it would have replaced stays. */
  add(snapshot: NativeChatVideoSnapshot, usedTimes: readonly number[]): boolean {
    const existing = this.frames.findIndex((frame) =>
      nativeChatSameVideoFrame(frame.time, snapshot.time)
    )
    const replaced = existing === -1 ? undefined : this.frames.splice(existing, 1)[0]
    this.frames.push(snapshot)
    this.pruneFrames(usedTimes)
    if (this.bytes() > NATIVE_CHAT_VIDEO_SNAPSHOTS_MAX_BYTES || !this.reserve()) {
      this.frames.splice(this.frames.indexOf(snapshot), 1)
      if (replaced) {
        this.frames.splice(Math.min(existing, this.frames.length), 0, replaced)
      }
      // What was kept before still fits: it was reserved a moment ago.
      this.reserve()
      return false
    }
    return true
  }

  prune(usedTimes: readonly number[]): void {
    this.pruneFrames(usedTimes)
    this.reserve()
  }

  /** The viewer is open, again after a remount (which leaves first). */
  enter(): void {
    this.left = false
  }

  /** The viewer closed. The frames and their share of the ledger go once no hand-off reads them:
   *  one that outlives the viewer (it closed mid-hand-off) keeps them until it ends. Judged a
   *  moment later, not now: a viewer that goes without closing hands its notes off from a cleanup
   *  that runs after this one in the same pass, and that hand-off must still find the frames. */
  leave(): void {
    this.left = true
    queueMicrotask(() => this.releaseIfDone())
  }

  /** A hand-off is reading these frames: they and their share stay until the returned end runs. */
  hold(): () => void {
    this.holds += 1
    let ended = false
    return () => {
      if (!ended) {
        ended = true
        this.holds -= 1
        this.releaseIfDone()
      }
    }
  }

  private releaseIfDone(): void {
    if (this.left && this.holds === 0) {
      this.reservation?.()
      this.reservation = null
      // Nothing reads them now: their bytes go with the last reference, not with the viewer's.
      this.frames.length = 0
    }
  }

  /** Takes exactly the kept frames' bytes from the ledger; false when they don't fit. */
  private reserve(): boolean {
    this.reservation?.()
    this.reservation = null
    const bytes = this.bytes()
    if (bytes === 0) {
      return true
    }
    this.reservation = reserveNativeChatMediaBytes('frames', bytes)
    return this.reservation !== null
  }

  private pruneFrames(usedTimes: readonly number[]): void {
    const newest = this.frames.at(-1)
    for (let index = this.frames.length - 1; index >= 0; index -= 1) {
      const frame = this.frames[index]!
      const used = usedTimes.some((time) => nativeChatSameVideoFrame(time, frame.time))
      if (!used && frame !== newest) {
        this.frames.splice(index, 1)
      }
    }
    // The editor allows no more noted frames than a message may carry; the newest is the spare,
    // even when Undo and Redo hold more frames than that.
    while (this.frames.length > NATIVE_CHAT_NOTE_MAX_FRAMES + 1) {
      const unused = this.frames.findIndex(
        (frame) =>
          frame !== newest && !usedTimes.some((time) => nativeChatSameVideoFrame(time, frame.time))
      )
      // A frame a note is on is never dropped; the byte budget still bounds what is kept.
      if (unused === -1) {
        break
      }
      this.frames.splice(unused, 1)
    }
  }

  bytes(): number {
    return this.frames.reduce((total, frame) => total + frame.png.size, 0)
  }

  get size(): number {
    return this.frames.length
  }
}

/** Whether the video has a known length. A recording still being written has none: it can't be
 *  moved to a note's frame reliably, so it is view-only. */
export function nativeChatVideoHasLength(video: Pick<HTMLVideoElement, 'duration'>): boolean {
  return Number.isFinite(video.duration) && video.duration > 0
}

/** Whether the video can be moved to any time in it: its seekable range covers the whole length.
 *  A file served without range reads, or a stream, may have a length yet only play from the start;
 *  notes, which move to their frames, are then view-only. */
export function nativeChatVideoSeeksWhole(
  video: Pick<HTMLVideoElement, 'duration' | 'seekable'>
): boolean {
  const ranges = video.seekable
  if (!nativeChatVideoHasLength(video) || ranges.length === 0) {
    return false
  }
  // A frame's worth of slack at either end, which containers round differently.
  if (ranges.start(0) > 0.05 || ranges.end(ranges.length - 1) < video.duration - 0.05) {
    return false
  }
  // And no gap inside: a frame in a hole between two ranges can't be moved to.
  for (let index = 1; index < ranges.length; index += 1) {
    if (ranges.start(index) > ranges.end(index - 1) + 0.05) {
      return false
    }
  }
  return true
}

/** Moves `video` to `time` and resolves once that frame is on screen. */
export async function seekNativeChatVideo(
  video: HTMLVideoElement,
  time: number,
  timeoutMs: number = NATIVE_CHAT_VIDEO_READY_TIMEOUT_MS
): Promise<void> {
  if (!nativeChatSameVideoFrame(video.currentTime, time)) {
    video.currentTime = time
    // A seek that never lands (a broken file, a stalled read) gives up rather than wait forever.
    if (!(await nativeChatVideoSeekSettled(video, timeoutMs))) {
      throw new Error('The video could not move to that time')
    }
  }
  await nextVideoFrame(video)
}

/** How long a seek or a first decode may take before a capture gives up on it. */
export const NATIVE_CHAT_VIDEO_READY_TIMEOUT_MS = 5000

/** Resolves true once `ready()` holds, checked now and after each of `events`; false if the video
 *  fails, is replaced, or `timeoutMs` passes first. */
function waitForVideo(
  video: HTMLVideoElement,
  ready: () => boolean,
  events: readonly string[],
  timeoutMs: number
): Promise<boolean> {
  if (ready()) {
    return Promise.resolve(true)
  }
  return new Promise((resolve) => {
    const finish = (result: boolean): void => {
      clearTimeout(timer)
      for (const name of events) {
        video.removeEventListener(name, check)
      }
      video.removeEventListener('error', fail)
      video.removeEventListener('emptied', fail)
      resolve(result)
    }
    const check = (): void => {
      if (ready()) {
        finish(true)
      }
    }
    const fail = (): void => finish(false)
    const timer = setTimeout(fail, timeoutMs)
    for (const name of events) {
      video.addEventListener(name, check)
    }
    video.addEventListener('error', fail)
    video.addEventListener('emptied', fail)
  })
}

/** Resolves once a seek in progress has its frame ready: true, or false if the video failed, was
 *  replaced or took too long instead. Resolves at once when no seek is pending. */
export function nativeChatVideoSeekSettled(
  video: HTMLVideoElement,
  timeoutMs: number = NATIVE_CHAT_VIDEO_READY_TIMEOUT_MS
): Promise<boolean> {
  return waitForVideo(video, () => !video.seeking, ['seeked'], timeoutMs)
}

/** HTMLMediaElement.HAVE_CURRENT_DATA: the frame at the playhead is decoded. */
const HAVE_CURRENT_DATA = 2

/** Whether the picture at the playhead is decoded. Metadata gives a size before any frame is: a
 *  capture then would read a blank or stale picture. */
export function nativeChatVideoHasCurrentFrame(video: HTMLVideoElement): boolean {
  return video.readyState >= HAVE_CURRENT_DATA && !video.seeking
}

/** Resolves true once the picture at the playhead is decoded; false if the video fails, is
 *  replaced, or takes longer than `timeoutMs`. */
export function nativeChatVideoCurrentFrameReady(
  video: HTMLVideoElement,
  timeoutMs: number = NATIVE_CHAT_VIDEO_READY_TIMEOUT_MS
): Promise<boolean> {
  return waitForVideo(
    video,
    () => nativeChatVideoHasCurrentFrame(video),
    ['loadeddata', 'canplay', 'seeked'],
    timeoutMs
  )
}

/** Overlays that float over everything (toasts, tooltips and popovers): hidden while a frame is
 *  read from the screen, since one over the picture would be sent with it. Returns the undo. */
export function hideNativeChatCaptureOverlays(doc: Document = document): () => void {
  const hidden = [
    ...doc.querySelectorAll<HTMLElement>(
      '[data-sonner-toaster], [data-radix-popper-content-wrapper]'
    )
  ].map((element) => {
    const before = element.style.visibility
    element.style.visibility = 'hidden'
    return () => {
      element.style.visibility = before
    }
  })
  return () => hidden.forEach((restore) => restore())
}

/** Whether anything outside `picture` is on top of it at any of a grid of points across `rect`:
 *  something the overlay hiding doesn't know of, which the capture would send. */
export function nativeChatFrameCovered(
  picture: HTMLElement,
  rect: { x: number; y: number; width: number; height: number },
  doc: Document = document
): boolean {
  for (const fx of [0.1, 0.5, 0.9]) {
    for (const fy of [0.1, 0.5, 0.9]) {
      const hit = doc.elementFromPoint(rect.x + rect.width * fx, rect.y + rect.height * fy)
      if (hit && !picture.contains(hit)) {
        return true
      }
    }
  }
  return false
}

/** Resolves true once the video's current frame has been painted, false if no paint came within
 *  a bound: a window that draws no frames (hidden, or covered) runs no frame callbacks. A wait
 *  that runs out cancels its callbacks, so none of them runs later. */
export function nextVideoFrame(video: HTMLVideoElement): Promise<boolean> {
  let cancel = (): void => {}
  let timer: ReturnType<typeof setTimeout> | undefined
  return new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), NATIVE_CHAT_FRAME_WAIT_MS)
    if (typeof video.requestVideoFrameCallback === 'function' && !video.paused) {
      const handle = video.requestVideoFrameCallback(() => resolve(true))
      cancel = () => video.cancelVideoFrameCallback(handle)
      return
    }
    // A paused video presents no new frames: two animation frames let the seeked one paint.
    let frame = 0
    cancel = () => cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => resolve(true))
    })
  }).finally(() => {
    clearTimeout(timer)
    cancel()
  })
}

/** The longest a wait for a frame to paint lasts. */
const NATIVE_CHAT_FRAME_WAIT_MS = 1000
