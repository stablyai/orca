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
import {
  nativeChatPictureSettled,
  nativeChatVideoShowsTime,
  nextPresentedPicture,
  NATIVE_CHAT_VIDEO_PICTURE_WAIT_MS
} from './native-chat-video-picture'

/** What capturing a frame came to: held, failed, refused because the frames kept are full,
 *  refused because something was on top of the picture and would have been sent with it, or
 *  refused because the file has no picture at that time (it is cut short) and the one on screen
 *  is from earlier. */
export type NativeChatVideoCaptureResult = 'held' | 'failed' | 'full' | 'covered' | 'unreadable'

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

/** Captures the frame at `time` from the window, in the media-work queue, and offers it to `add`.
 *  Kept only if the video is still paused on that frame once the screen was read. */
async function captureVideoFrame({
  time,
  video,
  layer,
  alive,
  add
}: {
  time: number
  video: React.RefObject<HTMLVideoElement | null>
  layer: React.RefObject<HTMLElement | null>
  alive: React.RefObject<boolean>
  add: (snapshot: NativeChatVideoSnapshot) => boolean
}): Promise<NativeChatVideoCaptureResult> {
  const captureFrame = window.api.nativeChat.captureFrame
  // Still on that frame, paused and decoded: what is on screen is the frame the note is made on.
  const onFrame = (): HTMLVideoElement | null => {
    const element = video.current
    return alive.current &&
      element &&
      element.paused &&
      nativeChatVideoHasCurrentFrame(element) &&
      nativeChatSameVideoFrame(element.currentTime, time)
      ? element
      : null
  }
  try {
    return await queueNativeChatMediaWork(async () => {
      // A seek still decoding shows the previous picture, and a first frame still loading shows
      // none: the capture waits for the picture at this time.
      const pending = video.current
      // The element and file this capture was asked for: a wait that ends on another file's
      // picture (the source swapped while it decoded) is not this request's frame.
      const source = pending?.currentSrc
      if (
        pending &&
        !(
          (await nativeChatVideoSeekSettled(pending)) &&
          (await nativeChatVideoCurrentFrameReady(pending))
        )
      ) {
        return 'failed'
      }
      // A file cut short says it is longer than its pictures and holds its last one past them: a
      // picture labelled with this time must be this time's.
      if (pending && !nativeChatVideoShowsTime(pending, time)) {
        // The picture of a time just moved to may still be on its way to the screen.
        await nextPresentedPicture(pending, NATIVE_CHAT_VIDEO_PICTURE_WAIT_MS)
        if (!nativeChatVideoShowsTime(pending, time)) {
          return 'unreadable'
        }
      }
      const element = onFrame()
      const target = layer.current
      if (!captureFrame || !element || !target || element !== pending) {
        return 'failed'
      }
      if (element.currentSrc !== source) {
        return 'failed'
      }
      const showOverlays = hideNativeChatCaptureOverlays()
      let shot: Awaited<ReturnType<typeof captureFrame>>
      let rect: ReturnType<typeof frameRect>
      try {
        // The marks, focus ring and overlays are hidden by now: let that paint, then read.
        await nextVideoFrame(element)
        // Measured only once the picture has its place for the viewer's present size: measured
        // earlier, a resize or the notes panel opening moves the picture off the rect, and the
        // cover check and the read both land beside it.
        if (!(await nativeChatPictureSettled(target))) {
          return 'failed'
        }
        rect = frameRect(target)
        const picture = target.parentElement ?? target
        if (nativeChatFrameCovered(picture, rect)) {
          return 'covered'
        }
        shot = await captureFrame(rect)
      } finally {
        showOverlays()
      }
      // Published only if nothing moved while it was read: the frame, the file, or the picture.
      if (
        onFrame() !== element ||
        element.currentSrc !== source ||
        !sameRect(frameRect(target), rect)
      ) {
        return 'failed'
      }
      const snapshot: NativeChatVideoSnapshot = {
        time,
        // A copy into a plain ArrayBuffer: IPC may hand back a view over a shared buffer.
        png: new Blob([new Uint8Array(shot.png)], { type: 'image/png' }),
        width: shot.width,
        height: shot.height
      }
      return add(snapshot) ? 'held' : 'full'
    })
  } catch (error) {
    console.error('[native-chat] video frame capture failed', error)
    return 'failed'
  }
}

/** Clean frames of a video for its notes. Each frame is captured from the window once, with the
 *  marks and focus ring hidden, before a mark is placed on it; Close draws every note on its own
 *  frame. Captures share the window's media-work queue, so one never overlaps drawing a marked
 *  image, and a capture is kept only if the video is still paused on its frame when it lands. */
export function useNativeChatVideoFrames({
  video,
  layer,
  keepTimes
}: {
  video: React.RefObject<HTMLVideoElement | null>
  /** The element covering exactly the video's picture: the marks layer. */
  layer: React.RefObject<HTMLElement | null>
  /** The frames notes are on, including one still being written: always kept. */
  keepTimes: readonly number[]
}): {
  /** True while a capture runs: marks and the focus ring are hidden so they aren't in the frame. */
  capturing: boolean
  /** The frame at `time` is held, capturing it now if it isn't. */
  ensure: (time: number) => Promise<NativeChatVideoCaptureResult>
  frame: NativeChatNotesFrameSource
  hold: () => () => void
} {
  const snapshots = useRef(new NativeChatVideoSnapshots())
  const [capturing, setCapturing] = useState(false)
  const kept = useRef(keepTimes)
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const alive = useRef(true)
  useEffect(() => {
    kept.current = keepTimes
    snapshots.current.prune(keepTimes)
  }, [keepTimes])
  useEffect(() => {
    alive.current = true
    const held = snapshots.current
    held.enter()
    return () => {
      alive.current = false
      held.leave()
    }
  }, [])

  const capture = useCallback(
    async (time: number): Promise<NativeChatVideoCaptureResult> => {
      if (!window.api.nativeChat.captureFrame) {
        return 'failed'
      }
      setCapturing(true)
      const result = await captureVideoFrame({
        time,
        video,
        layer,
        alive,
        add: (snapshot) => snapshots.current.add(snapshot, kept.current)
      })
      if (alive.current) {
        setCapturing(false)
      }
      return result
    },
    [layer, video]
  )

  // One capture at a time: a second click waits for the first, then finds its frame held.
  const ensure = useCallback(
    (time: number): Promise<NativeChatVideoCaptureResult> => {
      const run = queue.current.then(() =>
        snapshots.current.find(time) ? ('held' as const) : capture(time)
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
