import { Buffer } from 'node:buffer'
import {
  BrowserScreencastOpcode,
  encodeBrowserScreencastFrame,
  type BrowserScreencastFrameMetadata
} from '../../../../shared/browser/screencast/browser-screencast-protocol'
import type {
  BrowserScreencastOptions,
  PendingScreencastFrame
} from './browser-screencast-stream-types'

const BACKPRESSURE_RETRY_MS = 50

type BrowserScreencastFramePacerDeps = {
  /** Sends on the lane's CDP session: acks pace only the screencast they belong to. */
  sendCommand: (method: string, params: Record<string, unknown>) => Promise<unknown>
  options: BrowserScreencastOptions
  isClosed: () => boolean
  isStopping: () => boolean
  readZoomFactor: () => number
}

export type BrowserScreencastFramePacer = {
  queueFrame: (frame: PendingScreencastFrame) => void
  ackFrame: (sessionId: number | undefined) => void
  clearPending: (ackPending?: boolean) => void
  getSeq: () => number
}

export function createBrowserScreencastFramePacer(
  deps: BrowserScreencastFramePacerDeps
): BrowserScreencastFramePacer {
  const { sendCommand, options, isClosed, isStopping, readZoomFactor } = deps
  let seq = 0
  let lastFrameSentAt = 0
  let pendingFrame: PendingScreencastFrame | null = null
  let pendingFrameTimer: ReturnType<typeof setTimeout> | null = null
  let cleanMark: number | undefined
  let lastEmittedImage: Uint8Array | null = null
  let lastEmittedMeta: BrowserScreencastFrameMetadata | null = null

  const isDuplicateFrame = (frame: PendingScreencastFrame): boolean => {
    if (!lastEmittedImage || !lastEmittedMeta) {
      return false
    }
    if (
      lastEmittedImage.byteLength !== frame.image.byteLength ||
      lastEmittedMeta.cleanMark !== frame.metadata.cleanMark ||
      lastEmittedMeta.zoomFactor !== frame.metadata.zoomFactor ||
      lastEmittedMeta.deviceWidth !== frame.metadata.deviceWidth ||
      lastEmittedMeta.deviceHeight !== frame.metadata.deviceHeight ||
      lastEmittedMeta.imageWidth !== frame.metadata.imageWidth ||
      lastEmittedMeta.imageHeight !== frame.metadata.imageHeight ||
      lastEmittedMeta.scrollOffsetX !== frame.metadata.scrollOffsetX ||
      lastEmittedMeta.scrollOffsetY !== frame.metadata.scrollOffsetY ||
      lastEmittedMeta.pageScaleFactor !== frame.metadata.pageScaleFactor ||
      lastEmittedMeta.offsetTop !== frame.metadata.offsetTop
    ) {
      return false
    }
    return (
      Buffer.compare(
        Buffer.from(
          lastEmittedImage.buffer,
          lastEmittedImage.byteOffset,
          lastEmittedImage.byteLength
        ),
        Buffer.from(frame.image.buffer, frame.image.byteOffset, frame.image.byteLength)
      ) === 0
    )
  }

  const ackScreencastFrame = (sessionId: number | undefined): void => {
    if (sessionId === undefined) {
      return
    }
    // Delay ACKs for throttled frames to limit Chromium encoding work.
    void sendCommand('Page.screencastFrameAck', { sessionId }).catch(() => {})
  }

  const clearPendingFrameTimer = (ackPending = false): void => {
    const pending = pendingFrame
    pendingFrame = null
    if (pendingFrameTimer) {
      clearTimeout(pendingFrameTimer)
      pendingFrameTimer = null
    }
    if (ackPending) {
      ackScreencastFrame(pending?.sessionId)
    }
  }

  const emitFrame = (frame: PendingScreencastFrame): boolean => {
    if (isClosed() || isStopping()) {
      return false
    }
    // Skip re-encoding byte-identical live CDP frames while still ACKing CDP.
    // Never suppress snapshot captures (sessionId === undefined), which deliver the first frame to joining/reconnecting viewers on a still page.
    if (frame.sessionId !== undefined && isDuplicateFrame(frame)) {
      return true
    }
    lastFrameSentAt = Date.now()
    const accepted = options.onFrame(
      encodeBrowserScreencastFrame({
        opcode: BrowserScreencastOpcode.Frame,
        seq: seq++,
        format: options.format,
        metadata: frame.metadata,
        image: frame.image
      })
    )
    if (accepted !== false) {
      lastEmittedImage = frame.image
      lastEmittedMeta = frame.metadata
    }
    return accepted !== false
  }

  const schedulePendingFrameRetry = (): void => {
    if (pendingFrameTimer || isClosed() || isStopping()) {
      return
    }
    pendingFrameTimer = setTimeout(() => {
      pendingFrameTimer = null
      const latest = pendingFrame
      pendingFrame = null
      if (isClosed() || isStopping() || !latest) {
        return
      }
      if (emitFrame(latest)) {
        ackScreencastFrame(latest.sessionId)
      } else {
        pendingFrame = latest
        schedulePendingFrameRetry()
      }
    }, BACKPRESSURE_RETRY_MS)
  }

  const queueFrame = (rawFrame: PendingScreencastFrame): void => {
    if (isClosed() || isStopping()) {
      return
    }
    // Stamp zoomFactor at capture/arrival time so throttled or retried frames never carry a later zoom.
    // Frames after a marked capture carry its mark: a newer one may replace it while throttled.
    cleanMark = rawFrame.metadata.cleanMark ?? cleanMark
    const frame: PendingScreencastFrame = {
      ...rawFrame,
      metadata: {
        ...rawFrame.metadata,
        zoomFactor: rawFrame.metadata.zoomFactor ?? readZoomFactor(),
        ...(cleanMark === undefined ? {} : { cleanMark })
      }
    }
    const now = Date.now()
    const elapsed = now - lastFrameSentAt
    if (
      options.minFrameIntervalMs <= 0 ||
      lastFrameSentAt === 0 ||
      elapsed >= options.minFrameIntervalMs
    ) {
      clearPendingFrameTimer(true)
      if (emitFrame(frame)) {
        ackScreencastFrame(frame.sessionId)
      } else {
        pendingFrame = frame
        schedulePendingFrameRetry()
      }
      return
    }

    // Retain the newest throttled frame: a static page may never emit another.
    if (pendingFrame?.sessionId !== frame.sessionId) {
      ackScreencastFrame(pendingFrame?.sessionId)
    }
    pendingFrame = frame
    if (pendingFrameTimer) {
      return
    }
    pendingFrameTimer = setTimeout(
      () => {
        pendingFrameTimer = null
        const latest = pendingFrame
        pendingFrame = null
        if (isClosed() || isStopping() || !latest) {
          return
        }
        if (emitFrame(latest)) {
          ackScreencastFrame(latest.sessionId)
        } else {
          pendingFrame = latest
          schedulePendingFrameRetry()
        }
      },
      Math.max(0, options.minFrameIntervalMs - elapsed)
    )
  }

  return {
    queueFrame,
    ackFrame: ackScreencastFrame,
    clearPending: clearPendingFrameTimer,
    getSeq: () => seq
  }
}
