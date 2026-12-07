// What a frame capture checks about the picture before it reads the screen: that the picture is
// the one for its time, and that it has its place in the viewer.
import { nativeChatSameVideoFrame } from './native-chat-video-frames'

/** A picture shown at a time later than its own by more than this is not that time's picture.
 *  Moved to a time between two frames, the element shows the frame whose span covers it, or the
 *  next frame across a gap; it shows an older one only past the last picture the file holds (a
 *  file cut short says it is longer than its pictures). A frame rate under four a second, between
 *  its frames, would read the same way, so this is a quarter second, not one frame. */
const NATIVE_CHAT_VIDEO_STALE_PICTURE_SECONDS = 0.25

/** How far past the file's last picture a time still shows it: that picture's own span. */
const NATIVE_CHAT_VIDEO_LAST_PICTURE_SPAN_SECONDS = 0.05

/** A picture the element put on screen: the file, the picture's own media time, and the time the
 *  element was at when it showed it. */
type PresentedPicture = { src: string; time: number; at: number }
const presentedPictures = new WeakMap<HTMLVideoElement, PresentedPicture>()
/** Per element, the last picture of a file found to end before its stated length. */
const picturesEnds = new WeakMap<HTMLVideoElement, { src: string; time: number }>()
const followed = new WeakSet<HTMLVideoElement>()

/** Records every picture `video` puts on screen, so a capture can tell the picture shown from the
 *  time shown. Once per element; it follows the element's later files too. */
export function followNativeChatVideoPictures(video: HTMLVideoElement): void {
  if (typeof video.requestVideoFrameCallback !== 'function' || followed.has(video)) {
    return
  }
  followed.add(video)
  const next: VideoFrameRequestCallback = (_now, metadata) => {
    presentedPictures.set(video, {
      src: video.currentSrc,
      time: metadata.mediaTime,
      at: video.currentTime
    })
    video.requestVideoFrameCallback(next)
  }
  video.requestVideoFrameCallback(next)
}

/** Whether the picture `video` shows can be labelled `time`. False past a known end of the
 *  file's pictures, or when the picture on screen is older than `time` by more than a frame
 *  span could explain; true when nothing is known yet. A stale picture the element showed for
 *  this very time marks where the file's pictures end. */
export function nativeChatVideoShowsTime(video: HTMLVideoElement, time: number): boolean {
  const src = video.currentSrc
  const end = picturesEnds.get(video)
  if (end?.src === src && time > end.time + NATIVE_CHAT_VIDEO_LAST_PICTURE_SPAN_SECONDS) {
    return false
  }
  const shown = presentedPictures.get(video)
  if (shown?.src !== src || shown.time >= time - NATIVE_CHAT_VIDEO_STALE_PICTURE_SECONDS) {
    return true
  }
  if (nativeChatSameVideoFrame(shown.at, time)) {
    // Shown for this time and still older: nothing later in the file.
    picturesEnds.set(video, { src, time: shown.time })
  }
  return false
}

/** How long a capture waits for the picture of a time just moved to before judging it. */
export const NATIVE_CHAT_VIDEO_PICTURE_WAIT_MS = 300

/** Resolves once `video` presents its next picture, or after `timeoutMs`. A paused element that
 *  already shows the picture for its time presents none. */
export function nextPresentedPicture(video: HTMLVideoElement, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    if (typeof video.requestVideoFrameCallback !== 'function') {
      resolve()
      return
    }
    const timer = setTimeout(resolve, timeoutMs)
    video.requestVideoFrameCallback(() => {
      clearTimeout(timer)
      resolve()
    })
  })
}

/** Marks the viewer's viewport: the box the picture is laid out in and clipped to. */
const NATIVE_CHAT_MEDIA_VIEWPORT_ATTRIBUTE = 'data-native-chat-media-viewport'

/** Whether the picture lies wholly inside the viewer's viewport. The picture is placed from the
 *  viewport's size as last measured, and a window resize or the notes panel opening reaches that
 *  size a frame or more after the viewport itself changed: until then the picture keeps its old
 *  place, which can run past the viewport's edge and under the notes panel. */
export function nativeChatPictureInViewport(layer: HTMLElement): boolean {
  const viewport = layer.closest(`[${NATIVE_CHAT_MEDIA_VIEWPORT_ATTRIBUTE}]`)
  if (!viewport) {
    return true
  }
  const box = layer.getBoundingClientRect()
  const view = viewport.getBoundingClientRect()
  // Half a pixel either way: a fitted picture's edges land on fractions.
  return (
    box.left >= view.left - 0.5 &&
    box.top >= view.top - 0.5 &&
    box.right <= view.right + 0.5 &&
    box.bottom <= view.bottom + 0.5
  )
}

/** How long a capture waits for the picture to take its place after the viewer changed size. */
const NATIVE_CHAT_PICTURE_SETTLE_TIMEOUT_MS = 1000

/** Resolves true once the picture is wholly inside the viewport, checked each frame; false if it
 *  isn't within `timeoutMs`. */
export async function nativeChatPictureSettled(
  layer: HTMLElement,
  timeoutMs: number = NATIVE_CHAT_PICTURE_SETTLE_TIMEOUT_MS
): Promise<boolean> {
  let expired = false
  let timer: ReturnType<typeof setTimeout> | undefined
  // One deadline for the whole wait, kept by a timer: a window that draws no frames runs no
  // animation callbacks.
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      expired = true
      resolve()
    }, timeoutMs)
  })
  try {
    while (!nativeChatPictureInViewport(layer)) {
      if (expired) {
        return false
      }
      await Promise.race([
        deadline,
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      ])
    }
  } finally {
    clearTimeout(timer)
  }
  return true
}
