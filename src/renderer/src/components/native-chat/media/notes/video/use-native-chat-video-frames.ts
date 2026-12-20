import { useCallback, useEffect, useRef, useState } from 'react'
import {
  queueNativeChatMediaWork,
  type NativeChatNotesFrameSource
} from '../native-chat-notes-handoff'
import {
  NativeChatVideoSnapshots,
  hideNativeChatCaptureOverlays,
  nativeChatFrameCovered,
  nativeChatSameVideoFrame,
  nativeChatVideoCurrentFrameReady,
  nativeChatVideoHasCurrentFrame,
  nativeChatVideoSeekSettled,
  nextVideoFrame,
  type NativeChatVideoSnapshot
} from './native-chat-video-frames'
import { nativeChatPictureSettled } from './native-chat-video-placement'
import {
  nativeChatVideoPictureLabel,
  nativeChatVideoPictures,
  nativeChatVideoSettleOnPicture,
  stopFollowingNativeChatVideoPictures,
  type NativeChatVideoPictures
} from './native-chat-video-picture'

/** What capturing a frame came to: held, failed (it may work again), refused because the frames
 *  kept are full, refused because something was on top of the picture and would have been sent
 *  with it, or refused because the video can't say which picture it shows. */
export type NativeChatVideoCaptureResult = 'held' | 'failed' | 'full' | 'covered' | 'unreadable'

/** A held frame comes with its label: the time of the picture captured, which the playhead was
 *  moved to and which a note on it takes. */
export type NativeChatVideoCapture =
  | { result: 'held'; time: number }
  | { result: Exclude<NativeChatVideoCaptureResult, 'held'> }

/** The capture rect: the frame's on-screen box, inset to whole pixels so no letterbox edge shows. */
function frameRect(layer: HTMLElement): { x: number; y: number; width: number; height: number } {
  const box = layer.getBoundingClientRect()
  const x = Math.ceil(box.left)
  const y = Math.ceil(box.top)
  return { x, y, width: Math.floor(box.right) - x, height: Math.floor(box.bottom) - y }
}

function sameRect(a: ReturnType<typeof frameRect>, b: ReturnType<typeof frameRect>): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

/** Captures the picture the video shows from the window, in the media-work queue, and offers it
 *  to `add`. The playhead is first moved to that picture's own time, which labels it; the
 *  capture is kept only if that same picture, from the same seek of the same file, is still on
 *  screen once the screen was read. */
async function captureVideoFrame({
  video,
  layer,
  alive,
  follow,
  add
}: {
  video: React.RefObject<HTMLVideoElement | null>
  layer: React.RefObject<HTMLElement | null>
  alive: React.RefObject<boolean>
  /** The element's pictures, followed until the viewer goes. */
  follow: (element: HTMLVideoElement) => NativeChatVideoPictures | null
  add?: (snapshot: NativeChatVideoSnapshot) => boolean
}): Promise<NativeChatVideoCapture> {
  const captureFrame = window.api.nativeChat.captureFrame
  try {
    return await queueNativeChatMediaWork(async (): Promise<NativeChatVideoCapture> => {
      const element = video.current
      const target = layer.current
      if (!element || !target || !alive.current) {
        return { result: 'failed' }
      }
      // The file this capture is for: a wait that ends on another file's picture is not its frame.
      const source = element.currentSrc
      // A seek still decoding shows the previous picture, and a first frame still loading shows
      // none: wait for the picture at the playhead.
      const settled = async (): Promise<boolean> =>
        (await nativeChatVideoSeekSettled(element)) &&
        (await nativeChatVideoCurrentFrameReady(element)) &&
        element.currentSrc === source
      // Checked again after the wait, with nothing awaited before `follow`: a viewer closed during it
      // has already stopped what it followed, and a follower started now would outlive it.
      if (!(await settled()) || !alive.current || video.current !== element) {
        return { result: 'failed' }
      }
      // Followed once its first picture is in, if the player isn't already following it.
      const pictures = follow(element)
      if (!pictures) {
        return { result: 'unreadable' }
      }
      const picture = await nativeChatVideoSettleOnPicture(element, pictures, settled)
      if (!picture) {
        return { result: 'unreadable' }
      }
      const time = nativeChatVideoPictureLabel(picture.time)
      const seeks = pictures.seeks
      // Still that picture of that file, with no seek begun since, paused and decoded at its own
      // time.
      const onPicture = (): boolean => {
        const shown = pictures.current()
        return (
          alive.current &&
          video.current === element &&
          element.paused &&
          nativeChatVideoHasCurrentFrame(element) &&
          element.currentSrc === source &&
          pictures.seeks === seeks &&
          shown?.time === picture.time &&
          shown.at === picture.at &&
          nativeChatSameVideoFrame(element.currentTime, time)
        )
      }
      if (!onPicture()) {
        return { result: 'failed' }
      }
      // Tab notes reference the original video by time and position, without a screenshot.
      if (!add) {
        return { result: 'held', time }
      }
      if (!captureFrame) {
        return { result: 'failed' }
      }
      const showOverlays = hideNativeChatCaptureOverlays()
      let shot: Awaited<ReturnType<typeof captureFrame>>
      let rect: ReturnType<typeof frameRect>
      try {
        // Measured only once the picture has its place for the viewer's present size: measured
        // earlier, a resize or the notes panel opening moves the picture off the rect, and the
        // cover check and the read both land beside it.
        if (!(await nativeChatPictureSettled(target))) {
          return { result: 'failed' }
        }
        // The marks and overlays hidden, and the picture in its place: read only once
        // that has painted. With no paint, the screen may still show the marks.
        if (!(await nextVideoFrame(element))) {
          return { result: 'failed' }
        }
        rect = frameRect(target)
        const area = target.parentElement ?? target
        if (nativeChatFrameCovered(area, rect)) {
          return { result: 'covered' }
        }
        shot = await captureFrame(rect)
      } finally {
        showOverlays()
      }
      // Published only if nothing moved while it was read: the picture, its seek, the file, or
      // the place it is shown at.
      if (!onPicture() || !sameRect(frameRect(target), rect)) {
        return { result: 'failed' }
      }
      const snapshot: NativeChatVideoSnapshot = {
        time,
        // A copy into a plain ArrayBuffer: IPC may hand back a view over a shared buffer.
        png: new Blob([new Uint8Array(shot.png)], { type: 'image/png' }),
        width: shot.width,
        height: shot.height
      }
      return add(snapshot) ? { result: 'held', time } : { result: 'full' }
    })
  } catch (error) {
    console.error('[native-chat] video frame capture failed', error)
    return { result: 'failed' }
  }
}

/** Clean frames of a video for its notes. Each frame is captured from the window once, with the
 *  marks hidden, before a mark is placed on it; Close draws every note on its own
 *  frame. Captures share the window's media-work queue, so one never overlaps drawing a marked
 *  image, and a capture is kept only if the video is still paused on its frame when it lands. */
export function useNativeChatVideoFrames({
  video,
  layer,
  keepTimes,
  timeOnly = false
}: {
  timeOnly?: boolean
  video: React.RefObject<HTMLVideoElement | null>
  /** The element covering exactly the video's picture: the marks layer. */
  layer: React.RefObject<HTMLElement | null>
  /** The frames notes are on, including one still being written: always kept. */
  keepTimes: readonly number[]
}): {
  /** True while a capture runs: marks are hidden so they aren't in the frame. */
  capturing: boolean
  /** The frame at `time` is held, capturing the picture shown now if it isn't: held at that
   *  picture's own time, which the playhead moves to. */
  ensure: (time: number) => Promise<NativeChatVideoCapture>
  frame: NativeChatNotesFrameSource
  hold: () => () => void
} {
  const snapshots = useRef(new NativeChatVideoSnapshots())
  const [capturing, setCapturing] = useState(false)
  const kept = useRef(keepTimes)
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const alive = useRef(true)
  // Elements whose pictures a capture began following: they stop being followed with the viewer.
  const followed = useRef(new Set<HTMLVideoElement>())
  useEffect(() => {
    kept.current = keepTimes
    snapshots.current.prune(keepTimes)
  }, [keepTimes])
  useEffect(() => {
    alive.current = true
    const held = snapshots.current
    held.enter()
    const following = followed.current
    return () => {
      alive.current = false
      held.leave()
      for (const element of following) {
        stopFollowingNativeChatVideoPictures(element)
      }
      following.clear()
    }
  }, [])

  const capture = useCallback(async (): Promise<NativeChatVideoCapture> => {
    if (!timeOnly && !window.api.nativeChat.captureFrame) {
      return { result: 'failed' }
    }
    setCapturing(true)
    const result = await captureVideoFrame({
      video,
      layer,
      alive,
      follow: (element) => {
        followed.current.add(element)
        return nativeChatVideoPictures(element)
      },
      add: timeOnly ? undefined : (snapshot) => snapshots.current.add(snapshot, kept.current)
    })
    if (alive.current) {
      setCapturing(false)
    }
    return result
  }, [layer, video, timeOnly])

  // One capture at a time: a second click waits for the first, then finds its frame held.
  const ensure = useCallback(
    (time: number): Promise<NativeChatVideoCapture> => {
      const run = queue.current.then((): Promise<NativeChatVideoCapture> | NativeChatVideoCapture =>
        // A frame already held keeps its label: notes on it stay with it.
        snapshots.current.find(time) ? { result: 'held', time } : capture()
      )
      queue.current = run.catch(() => undefined)
      return run
    },
    [capture]
  )

  const frame = useCallback<NativeChatNotesFrameSource>(async (time) => {
    const snapshot = time === undefined ? undefined : snapshots.current.find(time)
    // Every frame a note is on is kept from its first mark until the viewer closes.
    if (!snapshot) {
      throw new Error('The video frame for these notes is not held')
    }
    const image = await createImageBitmap(snapshot.png)
    return { image, width: image.width, height: image.height, release: () => image.close() }
  }, [])

  // A hand-off reading these frames keeps them, and their share of the ledger, until it ends.
  const hold = useCallback((): (() => void) => snapshots.current.hold(), [])
  return { capturing, ensure, frame, hold }
}
