// Which picture a video shows, so a frame is labelled with that picture's own time. The element
// is moved to a time, but shows the frame whose span covers it, the next frame across a gap, or
// its last frame past the end of a file cut short; only the presented picture's media time says
// which. A frame is therefore read only at its picture's own time, with the playhead moved there.
import {
  NATIVE_CHAT_VIDEO_READY_TIMEOUT_MS,
  nativeChatSameVideoFrame,
  nativeChatVideoSeekSettled,
  nextVideoFrame
} from './native-chat-video-frames'

/** A picture the element presented: its file, its own media time, the playhead it was presented
 *  at, how many seeks had begun by then, and when it was presented. */
export type NativeChatVideoPicture = {
  readonly src: string
  readonly time: number
  readonly at: number
  readonly seeks: number
  readonly presentedAt: number
}

/** Follows the pictures one video element presents. */
export class NativeChatVideoPictures {
  private picture: NativeChatVideoPicture | null = null
  /** Seeks begun, by their `seeking` events. */
  private begun = 0
  /** When the element was last moved, or last began a load: a picture presented then or before is
   *  not one it shows now, however late its callback comes. Both clocks are `performance.now()`'s,
   *  coarsened alike: a picture presented within one tick of the cutoff reads as at it, and is
   *  refused rather than taken. */
  private staleUntil = Number.NEGATIVE_INFINITY
  private handle: number | null = null
  private disposed = false
  private readonly waiting = new Set<() => void>()

  constructor(private readonly video: HTMLVideoElement) {
    video.addEventListener('seeking', this.seeking)
    video.addEventListener('seeked', this.wake)
    video.addEventListener('emptied', this.emptied)
    video.addEventListener('pause', this.paused)
    this.handle = video.requestVideoFrameCallback(this.presented)
  }

  /** Seeks begun so far: a read with a seek begun during it may have read anything. */
  get seeks(): number {
    return this.begun
  }

  /** The picture on screen, if it is known: one presented for this file, with no seek begun
   *  since, or presented at the very playhead the element is at now (a seek's `seeking` event
   *  can come after the picture it ends on). */
  current(): NativeChatVideoPicture | null {
    const picture = this.picture
    if (!picture || this.video.seeking || picture.src !== this.video.currentSrc) {
      return null
    }
    return picture.seeks === this.begun || picture.at === this.video.currentTime ? picture : null
  }

  /** Moves the element to `time`; only a picture presented after the move counts. A move to the
   *  very playhead presents no picture, so the one on screen stays. */
  moveTo(time: number): void {
    if (time !== this.video.currentTime || this.video.seeking) {
      this.picture = null
      this.staleUntil = performance.now()
    }
    this.video.currentTime = time
  }

  /** The picture on screen, waiting up to `timeoutMs` for one to be presented; null if none is.
   *  Never the element's time instead: that is where it was moved, not what it shows. */
  async next(timeoutMs: number): Promise<NativeChatVideoPicture | null> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const picture = this.disposed ? null : this.current()
      const left = deadline - Date.now()
      if (picture || left <= 0 || this.disposed) {
        return picture
      }
      await new Promise<void>((resolve) => {
        const done = (): void => {
          clearTimeout(timer)
          this.waiting.delete(done)
          resolve()
        }
        const timer = setTimeout(done, left)
        this.waiting.add(done)
      })
    }
  }

  dispose(): void {
    this.disposed = true
    this.video.removeEventListener('seeking', this.seeking)
    this.video.removeEventListener('seeked', this.wake)
    this.video.removeEventListener('emptied', this.emptied)
    this.video.removeEventListener('pause', this.paused)
    if (this.handle !== null) {
      this.video.cancelVideoFrameCallback(this.handle)
      this.handle = null
    }
    this.picture = null
    this.wake()
  }

  /** Wakes the waits: a picture was presented, or a seek ended and the picture it presented on
   *  the way may now be the one shown. */
  private readonly wake = (): void => {
    for (const done of this.waiting) {
      done()
    }
  }

  private readonly seeking = (): void => {
    this.begun += 1
  }

  /** A load, even of the same URL, shows none of the pictures presented up to its start. The cutoff
   *  is that start, when the event was made: a fast load's first picture, presented after it, can
   *  come before the event does, and stays. Chromium makes the event as the load begins and only
   *  queues it, so its `timeStamp` is that moment; this is from its source, not measured. Were it
   *  made later, the cutoff would only move later: a fast first picture would be refused, never a
   *  stale one taken. A new element for the same URL needs no event: pictures are followed per
   *  element. */
  private readonly emptied = (event: Event): void => {
    this.staleUntil = Math.max(this.staleUntil, event.timeStamp)
    if (this.picture && this.picture.presentedAt <= this.staleUntil) {
      this.picture = null
    }
  }

  /** Pausing presents no picture: the one on screen stays, now at the playhead it paused at, so a
   *  seek to that very playhead (which presents nothing) still finds it. */
  private readonly paused = (): void => {
    const picture = this.picture
    if (picture && picture.seeks === this.begun) {
      this.picture = { ...picture, at: this.video.currentTime }
    }
  }

  private readonly presented: VideoFrameRequestCallback = (_now, metadata) => {
    this.handle = this.video.requestVideoFrameCallback(this.presented)
    // Presented at or before the last move or the last load's start: not the picture on screen.
    // A paused seek presents one picture, often before its `seeked` event, while `seeking` is still
    // true: it is kept, and is shown once the seek ends (`current` reads nothing mid-seek). A
    // picture of an earlier seek that one began over may be kept this way too, until the later
    // seek's own picture replaces it; a capture takes it only at its own time, moving there first.
    if (metadata.presentationTime > this.staleUntil) {
      this.picture = {
        src: this.video.currentSrc,
        time: metadata.mediaTime,
        at: this.video.currentTime,
        seeks: this.begun,
        presentedAt: metadata.presentationTime
      }
    }
    this.wake()
  }
}

const followed = new WeakMap<HTMLVideoElement, NativeChatVideoPictures>()

/** The pictures `video` presents, followed from the first call until `stopFollowing...`. Null when
 *  the element can't say which picture it shows: then no frame of it can be labelled. */
export function nativeChatVideoPictures(video: HTMLVideoElement): NativeChatVideoPictures | null {
  if (typeof video.requestVideoFrameCallback !== 'function') {
    return null
  }
  let pictures = followed.get(video)
  if (!pictures) {
    pictures = new NativeChatVideoPictures(video)
    followed.set(video, pictures)
  }
  return pictures
}

export function stopFollowingNativeChatVideoPictures(video: HTMLVideoElement): void {
  followed.get(video)?.dispose()
  followed.delete(video)
}

/** Moves `video` to `time`. Every move of the viewer's video goes through here, so a followed
 *  element's pictures presented before the move are never taken for the one it shows after it,
 *  however late their callbacks come. The fence is set at the move itself, before any picture of
 *  the seek can be presented, so the seek's own picture counts even ahead of its `seeking` event. */
export function moveNativeChatVideo(video: HTMLVideoElement, time: number): void {
  const pictures = followed.get(video)
  if (pictures) {
    pictures.moveTo(time)
  } else {
    video.currentTime = time
  }
}

/** Moves `video` to `time` and resolves once that frame is on screen. */
export async function seekNativeChatVideo(
  video: HTMLVideoElement,
  time: number,
  timeoutMs: number = NATIVE_CHAT_VIDEO_READY_TIMEOUT_MS
): Promise<void> {
  if (!nativeChatSameVideoFrame(video.currentTime, time)) {
    moveNativeChatVideo(video, time)
    // A seek that never lands (a broken file, a stalled read) gives up rather than wait forever.
    if (!(await nativeChatVideoSeekSettled(video, timeoutMs))) {
      throw new Error('The video could not move to that time')
    }
  }
  await nextVideoFrame(video)
}

/** A picture's label: its media time to the millisecond, rounded up, so moving the element to the
 *  label shows that picture again rather than the one before it. */
export function nativeChatVideoPictureLabel(mediaTime: number): number {
  return Math.max(0, Math.ceil(mediaTime * 1000 - 1e-6) / 1000)
}

/** How long a capture waits for a picture to be presented: paused in mid-play on a busy machine, the
 *  one it stopped on can come late. */
const PICTURE_WAIT_MS = 1500
/** Moves to a picture's own time that may be tried before giving up. */
const PICTURE_MOVES = 2

/** Moves `video` to the picture it shows and resolves that picture once the playhead and its
 *  label agree. Null when no picture is presented, or when a move shows any picture but the one
 *  on screen at the start: the frame marked is that one, so a neighbour is refused rather than
 *  taken in its place. `moved` waits for a move to settle. */
export async function nativeChatVideoSettleOnPicture(
  video: HTMLVideoElement,
  pictures: NativeChatVideoPictures,
  moved: () => Promise<boolean>
): Promise<NativeChatVideoPicture | null> {
  let marked: number | null = null
  for (let move = 0; ; move += 1) {
    const picture = await pictures.next(PICTURE_WAIT_MS)
    if (!picture || (marked !== null && picture.time !== marked)) {
      return null
    }
    marked = picture.time
    const label = nativeChatVideoPictureLabel(picture.time)
    if (nativeChatSameVideoFrame(video.currentTime, label)) {
      return picture
    }
    if (move >= PICTURE_MOVES) {
      return null
    }
    pictures.moveTo(label)
    if (!(await moved())) {
      return null
    }
  }
}
