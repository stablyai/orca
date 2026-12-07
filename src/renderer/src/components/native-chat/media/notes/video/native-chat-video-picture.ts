// Which picture a video shows, so a frame is labelled with that picture's own time. The element
// is moved to a time, but shows the frame whose span covers it, the next frame across a gap, or
// its last frame past the end of a file cut short; only the presented picture's media time says
// which. A frame is therefore read only at its picture's own time, with the playhead moved there.
import { nativeChatSameVideoFrame } from './native-chat-video-frames'

/** A picture the element presented: its file, its own media time, and which seek it was for. */
export type NativeChatVideoPicture = {
  readonly src: string
  readonly time: number
  readonly seek: number
}

/** Follows the pictures one video element presents. A seek or a new file starts over: a picture
 *  presented before it says nothing about what is on screen after it. */
export class NativeChatVideoPictures {
  private picture: NativeChatVideoPicture | null = null
  /** Counts seeks (and file loads): a picture belongs to the one it was presented after. */
  private seek = 0
  private handle: number | null = null
  private readonly waiting = new Set<() => void>()

  constructor(private readonly video: HTMLVideoElement) {
    video.addEventListener('seeking', this.restart)
    video.addEventListener('emptied', this.restart)
    this.handle = video.requestVideoFrameCallback(this.presented)
  }

  /** The picture on screen for the current seek of the current file, if one was presented. */
  current(): NativeChatVideoPicture | null {
    const picture = this.picture
    // Mid-seek, the picture is the one being left, whether or not `seeking` has fired yet.
    return picture &&
      !this.video.seeking &&
      picture.seek === this.seek &&
      picture.src === this.video.currentSrc
      ? picture
      : null
  }

  /** The picture for the current seek, waiting up to `timeoutMs` for it to be presented; null if
   *  none is. Never the element's time instead: that is where it was moved, not what it shows. */
  async next(timeoutMs: number): Promise<NativeChatVideoPicture | null> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const picture = this.current()
      const left = deadline - Date.now()
      if (picture || left <= 0) {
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
    this.video.removeEventListener('seeking', this.restart)
    this.video.removeEventListener('emptied', this.restart)
    if (this.handle !== null) {
      this.video.cancelVideoFrameCallback(this.handle)
      this.handle = null
    }
    this.picture = null
    for (const done of this.waiting) {
      done()
    }
  }

  private readonly restart = (): void => {
    this.seek += 1
    this.picture = null
  }

  private readonly presented: VideoFrameRequestCallback = (_now, metadata) => {
    // Presented while a seek is still under way: the picture it ends on comes after.
    this.picture = this.video.seeking
      ? null
      : { src: this.video.currentSrc, time: metadata.mediaTime, seek: this.seek }
    this.handle = this.video.requestVideoFrameCallback(this.presented)
    for (const done of this.waiting) {
      done()
    }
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

/** A picture's label: its media time to the millisecond, rounded up, so moving the element to the
 *  label shows that picture again rather than the one before it. */
export function nativeChatVideoPictureLabel(mediaTime: number): number {
  return Math.max(0, Math.ceil(mediaTime * 1000 - 1e-6) / 1000)
}

/** How long a capture waits for the picture of a seek to be presented. */
const PICTURE_WAIT_MS = 500
/** Moves to a picture's own time that may be tried before giving up: a move can land a frame
 *  early, and a picture may not be presented at all. */
const PICTURE_MOVES = 3

function nudged(video: HTMLVideoElement): number {
  const later = video.currentTime + 0.001
  return later <= video.duration ? later : Math.max(0, video.currentTime - 0.001)
}

/** Moves `video` to the picture it shows and resolves that picture once the playhead, the label
 *  and the picture on screen agree; null when they can't be made to (no picture is presented, or
 *  moves keep landing elsewhere). `moved` waits for a move to settle. */
export async function nativeChatVideoSettleOnPicture(
  video: HTMLVideoElement,
  pictures: NativeChatVideoPictures,
  moved: () => Promise<boolean>
): Promise<NativeChatVideoPicture | null> {
  for (let move = 0; ; move += 1) {
    const picture = await pictures.next(PICTURE_WAIT_MS)
    if (
      picture &&
      nativeChatSameVideoFrame(video.currentTime, nativeChatVideoPictureLabel(picture.time))
    ) {
      return picture
    }
    if (move >= PICTURE_MOVES) {
      return null
    }
    // To the picture's own time. With none presented (the element was followed only now, or the
    // last move changed nothing on screen), a millisecond along: a move to the very same time
    // presents nothing, a move elsewhere presents the picture there.
    video.currentTime = picture ? nativeChatVideoPictureLabel(picture.time) : nudged(video)
    if (!(await moved())) {
      return null
    }
  }
}
