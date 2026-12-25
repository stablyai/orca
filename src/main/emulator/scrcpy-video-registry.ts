import { AndroidViewerGrants, type AndroidViewerAccess } from './android/android-viewer-grants'
import { listenForPairedAndroidVideo } from './android/paired-android-video'
import type { ScrcpyVideoMeta } from './android/scrcpy-video-frame-parser'
import type { ScrcpyControlTarget } from './android/scrcpy-stream-session'

// Cache metadata, decoder config, and the current GOP for late subscribers. The entry also
// holds the session's control channel so input reaches the server that produces the video.

// A replay needs every delta. A 10 s GOP at 8 Mbps is about 10 MB; this only bounds an encoder that stops sending keyframes.
const MAX_GOP_BYTES = 64 * 1024 * 1024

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
  | { type: 'end'; message?: string }

export type ScrcpyVideoSubscriber = (event: ScrcpyVideoEvent) => void

type RegistryEntry = {
  paired?: Promise<{ url: string; port: number; close(): void }>
  installer?: (path: string) => Promise<void>
  idleTimer?: NodeJS.Timeout
  viewers?: AndroidViewerGrants
  localViewers?: Set<ScrcpyVideoSubscriber>
  pairedPort?: number
  meta?: ScrcpyVideoMeta
  config?: ScrcpyVideoFrameMessage
  gop: ScrcpyVideoFrameMessage[]
  gopBytes: number
  /** The GOP outgrew its bound, so no later viewer can decode this stream until its next keyframe. */
  gopLost: boolean
  subscribers: Set<ScrcpyVideoSubscriber>
  close: () => void
  control?: ScrcpyControlTarget
}

export class ScrcpyVideoRegistry {
  private readonly entries = new Map<string, RegistryEntry>()

  register(deviceId: string, close: () => void, installer?: (path: string) => Promise<void>): void {
    this.entries.set(deviceId, {
      subscribers: new Set(),
      gop: [],
      gopBytes: 0,
      gopLost: false,
      installer,
      close
    })
  }

  attachControl(deviceId: string, control: ScrcpyControlTarget): void {
    const entry = this.entries.get(deviceId)
    if (entry) {
      entry.control = control
    }
  }

  installer(deviceId: string) {
    return this.entries.get(deviceId)?.installer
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
        entry.gopLost = true
      }
    }
    for (const subscriber of entry.subscribers) {
      subscriber({ type: 'frame', frame })
    }
  }

  subscribeLocal(deviceId: string, subscriber: ScrcpyVideoSubscriber): () => void {
    const entry = this.entries.get(deviceId)
    const unsubscribe = this.subscribe(deviceId, subscriber)
    if (entry) {
      entry.localViewers ??= new Set()
      entry.localViewers.add(subscriber)
    }
    return () => {
      entry?.localViewers?.delete(subscriber)
      unsubscribe()
    }
  }

  isWatchedLocally(deviceId: string): boolean {
    return !!this.entries.get(deviceId)?.localViewers?.size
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
    if (entry.meta) {
      subscriber({ type: 'meta', meta: entry.meta })
    }
    if (entry.config) {
      subscriber({ type: 'frame', frame: entry.config })
    }
    for (const frame of entry.gop) {
      subscriber({ type: 'frame', frame })
    }
    clearTimeout(entry.idleTimer)
    entry.subscribers.add(subscriber)
    return () => {
      entry.subscribers.delete(subscriber)
      this.expireUnwatched(deviceId, entry)
    }
  }

  private expireUnwatched(deviceId: string, entry: RegistryEntry) {
    if (!entry.paired || entry.subscribers.size || this.entries.get(deviceId) !== entry) {
      return
    }
    clearTimeout(entry.idleTimer)
    entry.idleTimer = setTimeout(() => {
      if (this.entries.get(deviceId) === entry && !entry.subscribers.size) {
        this.stop(deviceId)
      }
    }, 60_000).unref()
  }

  activeViewer(deviceId: string, peer: string) {
    return this.entries.get(deviceId)?.viewers?.active(peer)
  }

  async pairedUrl(deviceId: string, access?: AndroidViewerAccess): Promise<string> {
    const entry = this.entries.get(deviceId)
    if (!entry) {
      throw new Error('The Android video stream ended.')
    }
    const viewers = (entry.viewers ??= new AndroidViewerGrants())
    entry.paired ??= listenForPairedAndroidVideo(
      this,
      deviceId,
      undefined,
      undefined,
      'android',
      viewers
    ).catch((error: unknown) => {
      entry.paired = undefined
      throw error
    })
    const server = await entry.paired
    if (this.entries.get(deviceId) !== entry) {
      throw new Error('The Android video stream ended.')
    }
    entry.pairedPort = server.port
    this.expireUnwatched(deviceId, entry)
    return access ? new URL(`${viewers.issue(access)}/stream.scrcpy`, server.url).href : server.url
  }

  pairedPort(deviceId: string): number | undefined {
    return this.entries.get(deviceId)?.pairedPort
  }

  stop(deviceId: string, message?: string): void {
    const entry = this.entries.get(deviceId)
    if (!entry) {
      return
    }
    clearTimeout(entry.idleTimer)
    this.entries.delete(deviceId)
    entry.viewers?.close()
    void entry.paired?.then(
      (server) => server.close(),
      () => {}
    )
    entry.close()
    for (const subscriber of entry.subscribers) {
      subscriber({ type: 'end', message })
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
