import { NATIVE_CHAT_NOTE_MAX_FRAMES, nativeChatSameNoteFrame } from '../native-chat-media-notes'

/** The PNG bytes of clean frames one viewer keeps at once. Each is at most the notes-image byte
 *  limit and at most nine are kept, so this is a backstop that is checked rather than assumed. */
export const NATIVE_CHAT_VIDEO_SNAPSHOTS_MAX_BYTES = 48 * 1024 * 1024

/** A note's time: the playhead to the millisecond, so the same paused frame always matches. */
export function nativeChatVideoNoteTime(currentTime: number): number {
  return Math.round(currentTime * 1000) / 1000
}

/** The same rule the hand-off groups notes by, so a frame captured for a note is the one drawn. */
export function nativeChatSameVideoFrame(a: number | undefined, b: number | undefined): boolean {
  return a !== undefined && b !== undefined && nativeChatSameNoteFrame(a, b)
}

export type NativeChatVideoSnapshot = { time: number; png: Blob; width: number; height: number }

/** The clean frames captured for a video's notes: each frame once, before any mark is drawn on it.
 *  Kept: every frame a note (added or still being written) is on, plus the last one captured. */
export class NativeChatVideoSnapshots {
  private readonly frames: NativeChatVideoSnapshot[] = []

  find(time: number): NativeChatVideoSnapshot | undefined {
    return this.frames.find((frame) => nativeChatSameVideoFrame(frame.time, time))
  }

  /** Keeps `snapshot` and drops frames no note uses, except the newest. False, keeping nothing new,
   *  when the frames notes use would leave no room for it; a frame it would have replaced stays. */
  add(snapshot: NativeChatVideoSnapshot, usedTimes: readonly number[]): boolean {
    const existing = this.frames.findIndex((frame) =>
      nativeChatSameVideoFrame(frame.time, snapshot.time)
    )
    const replaced = existing === -1 ? undefined : this.frames.splice(existing, 1)[0]
    this.frames.push(snapshot)
    this.prune(usedTimes)
    if (this.bytes() > NATIVE_CHAT_VIDEO_SNAPSHOTS_MAX_BYTES) {
      this.frames.splice(this.frames.indexOf(snapshot), 1)
      if (replaced) {
        this.frames.splice(Math.min(existing, this.frames.length), 0, replaced)
      }
      return false
    }
    return true
  }

  prune(usedTimes: readonly number[]): void {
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

/** Moves `video` to `time` and resolves once that frame is on screen. */
export async function seekNativeChatVideo(video: HTMLVideoElement, time: number): Promise<void> {
  if (!nativeChatSameVideoFrame(video.currentTime, time)) {
    await new Promise<void>((resolve, reject) => {
      const done = (): void => {
        video.removeEventListener('seeked', done)
        video.removeEventListener('error', fail)
        resolve()
      }
      const fail = (): void => {
        video.removeEventListener('seeked', done)
        video.removeEventListener('error', fail)
        reject(new Error('The video could not move to that time'))
      }
      video.addEventListener('seeked', done)
      video.addEventListener('error', fail)
      video.currentTime = time
    })
  }
  await nextVideoFrame(video)
}

/** Resolves once a seek in progress has its frame ready: true, or false if the video failed or was
 *  replaced instead. Resolves at once when no seek is pending. */
export function nativeChatVideoSeekSettled(video: HTMLVideoElement): Promise<boolean> {
  if (!video.seeking) {
    return Promise.resolve(true)
  }
  return new Promise((resolve) => {
    const settle = (ready: boolean) => (): void => {
      video.removeEventListener('seeked', seeked)
      video.removeEventListener('error', failed)
      video.removeEventListener('emptied', failed)
      resolve(ready)
    }
    const seeked = settle(true)
    const failed = settle(false)
    video.addEventListener('seeked', seeked)
    video.addEventListener('error', failed)
    video.addEventListener('emptied', failed)
  })
}

/** Resolves once the video's current frame has been presented. */
export function nextVideoFrame(video: HTMLVideoElement): Promise<void> {
  return new Promise((resolve) => {
    if (typeof video.requestVideoFrameCallback === 'function' && !video.paused) {
      video.requestVideoFrameCallback(() => resolve())
      return
    }
    // A paused video presents no new frames: two animation frames let the seeked one paint.
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  })
}
