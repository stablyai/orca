import type { ScrcpyVideoMeta } from './android/scrcpy-video-frame-parser'
import type { ScrcpyControlTarget } from './android/scrcpy-stream-session'

// Cache metadata, decoder config, and the current GOP for late subscribers. The entry also
// holds the session's control channel so input reaches the server that produces the video.

// A replay needs every delta. A 10 s GOP at 8 Mbps is about 10 MB; this only bounds an encoder that stops sending keyframes.
const MAX_GOP_BYTES = 16 * 1024 * 1024
// Drop buffered GOP frames once no pane is watching so hidden emulator sessions do not hold video buffers indefinitely.
const UNWATCHED_GOP_IDLE_MS = 60_000

export type ScrcpyVideoFrameMessage = {
  config: boolean
  keyFrame: boolean
  pts: string
  bytes: ArrayBuffer
}

export type ScrcpyVideoEvent =
  | { type: 'meta'; meta: ScrcpyVideoMeta }
  | { type: 'frame'; frame: ScrcpyVideoFrameMessage }
  // The scrcpy session is gone; subscribers must restart it rather than wait for frames.
  | { type: 'end' }

export type ScrcpyVideoSubscriber = (event: ScrcpyVideoEvent) => void

type RegistryEntry = {
  meta?: ScrcpyVideoMeta
  config?: ScrcpyVideoFrameMessage
  gop: ScrcpyVideoFrameMessage[]
  gopBytes: number
  /** The GOP outgrew its bound, so no later viewer can decode this stream until its next keyframe. */
  gopLost: boolean
  unwatchedIdle: boolean
  unwatchedTimer?: ReturnType<typeof setTimeout>
  subscribers: Set<ScrcpyVideoSubscriber>
  close: () => void
  control?: ScrcpyControlTarget
}

class ScrcpyVideoRegistry {
  private readonly entries = new Map<string, RegistryEntry>()

  private clearUnwatchedTimer(entry: RegistryEntry): void {
    if (entry.unwatchedTimer !== undefined) {
      clearTimeout(entry.unwatchedTimer)
      entry.unwatchedTimer = undefined
    }
  }

  private armUnwatchedGopDrop(deviceId: string, entry: RegistryEntry): void {
    this.clearUnwatchedTimer(entry)
    entry.unwatchedTimer = setTimeout(() => {
      entry.unwatchedTimer = undefined
      if (this.entries.get(deviceId) !== entry || entry.subscribers.size > 0) {
        return
      }
      entry.gop = []
      entry.gopBytes = 0
      entry.gopLost = true
      entry.unwatchedIdle = true
    }, UNWATCHED_GOP_IDLE_MS)
    entry.unwatchedTimer.unref?.()
  }

  register(deviceId: string, close: () => void): void {
    const previous = this.entries.get(deviceId)
    if (previous) {
      this.clearUnwatchedTimer(previous)
    }
    const entry: RegistryEntry = {
      subscribers: new Set(),
      gop: [],
      gopBytes: 0,
      gopLost: false,
      unwatchedIdle: false,
      close
    }
    this.entries.set(deviceId, entry)
    this.armUnwatchedGopDrop(deviceId, entry)
  }

  attachControl(deviceId: string, control: ScrcpyControlTarget): void {
    const entry = this.entries.get(deviceId)
    if (entry) {
      entry.control = control
    }
  }

  control(deviceId: string): ScrcpyControlTarget | null {
    return this.entries.get(deviceId)?.control ?? null
  }

  pushMeta(deviceId: string, meta: ScrcpyVideoMeta): void {
    const entry = this.entries.get(deviceId)
    if (!entry) {
      return
    }
    entry.meta = meta
    for (const subscriber of entry.subscribers) {
      subscriber({ type: 'meta', meta })
    }
  }

  pushFrame(deviceId: string, frame: ScrcpyVideoFrameMessage): void {
    const entry = this.entries.get(deviceId)
    if (!entry) {
      return
    }
    if (frame.config) {
      entry.config = frame
    } else if (entry.unwatchedIdle && entry.subscribers.size === 0) {
      return
    } else if (frame.keyFrame) {
      entry.gop = [frame]
      entry.gopBytes = frame.bytes.byteLength
      entry.gopLost = false
    } else if (entry.gop.length > 0) {
      // Cache deltas only after a keyframe; pre-keyframe deltas are still delivered live.
      entry.gop.push(frame)
      entry.gopBytes += frame.bytes.byteLength
      if (entry.gopBytes > MAX_GOP_BYTES) {
        entry.gop = []
        entry.gopBytes = 0
        entry.gopLost = true
      }
    }
    for (const subscriber of entry.subscribers) {
      subscriber({ type: 'frame', frame })
    }
  }

  subscribe(deviceId: string, subscriber: ScrcpyVideoSubscriber): () => void {
    // Only a new session can give this viewer a keyframe.
    if (this.entries.get(deviceId)?.gopLost) {
      this.stop(deviceId)
    }
    const entry = this.entries.get(deviceId)
    if (!entry) {
      subscriber({ type: 'end' })
      return () => {}
    }
    this.clearUnwatchedTimer(entry)
    entry.unwatchedIdle = false
    if (entry.meta) {
      subscriber({ type: 'meta', meta: entry.meta })
    }
    if (entry.config) {
      subscriber({ type: 'frame', frame: entry.config })
    }
    for (const frame of entry.gop) {
      subscriber({ type: 'frame', frame })
    }
    entry.subscribers.add(subscriber)
    return () => {
      entry.subscribers.delete(subscriber)
      if (entry.subscribers.size === 0 && this.entries.get(deviceId) === entry) {
        this.armUnwatchedGopDrop(deviceId, entry)
      }
    }
  }

  stop(deviceId: string): void {
    const entry = this.entries.get(deviceId)
    if (!entry) {
      return
    }
    this.clearUnwatchedTimer(entry)
    this.entries.delete(deviceId)
    entry.close()
    for (const subscriber of entry.subscribers) {
      subscriber({ type: 'end' })
    }
    entry.subscribers.clear()
  }

  has(deviceId: string): boolean {
    return this.entries.has(deviceId)
  }

  /** True while a pane is showing the device's video. */
  isWatched(deviceId: string): boolean {
    return (this.entries.get(deviceId)?.subscribers.size ?? 0) > 0
  }
}

export const scrcpyVideoRegistry = new ScrcpyVideoRegistry()
