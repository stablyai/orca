import { useCallback, useEffect, useRef, useState } from 'react'
import {
  queueNativeChatMediaWork,
  type NativeChatNotesFrameSource
} from '../native-chat-notes-handoff'
import {
  NativeChatVideoSnapshots,
  nativeChatSameVideoFrame,
  nativeChatVideoSeekSettled,
  nextVideoFrame,
  type NativeChatVideoSnapshot
} from './native-chat-video-frames'

/** What capturing a frame came to: held, failed, or refused because the frames kept are full. */
export type NativeChatVideoCaptureResult = 'held' | 'failed' | 'full'

/** The capture rect: the frame's on-screen box, inset to whole pixels so no letterbox edge shows. */
function frameRect(layer: HTMLElement): { x: number; y: number; width: number; height: number } {
  const box = layer.getBoundingClientRect()
  const x = Math.ceil(box.left)
  const y = Math.ceil(box.top)
  return { x, y, width: Math.floor(box.right) - x, height: Math.floor(box.bottom) - y }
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
  // Still on that frame and paused: what is on screen is the frame the note is made on.
  const onFrame = (): HTMLVideoElement | null => {
    const element = video.current
    return alive.current &&
      element &&
      element.paused &&
      !element.seeking &&
      nativeChatSameVideoFrame(element.currentTime, time)
      ? element
      : null
  }
  try {
    return await queueNativeChatMediaWork(async () => {
      // A seek still decoding shows the previous picture: the capture waits for the new one.
      const seeking = video.current
      if (seeking && !(await nativeChatVideoSeekSettled(seeking))) {
        return 'failed'
      }
      const element = onFrame()
      const target = layer.current
      if (!captureFrame || !element || !target) {
        return 'failed'
      }
      // The marks and focus ring are hidden by now: let that paint before reading the screen.
      await nextVideoFrame(element)
      const shot = await captureFrame(frameRect(target))
      // Published only if nothing moved while it was read.
      if (!onFrame()) {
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
    return () => {
      alive.current = false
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

  return { capturing, ensure, frame }
}
