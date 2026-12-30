import {
  BrowserScreencastOpcode,
  encodeBrowserScreencastFrame,
  type BrowserScreencastFrameMetadata
} from '#shared/browser/screencast/browser-screencast-protocol'
import { createCleanMarkWaiters } from './browser-screencast-clean-frame'
import {
  isDuplicateDecodedScreencastFrame,
  isDuplicateRawLiveScreencastFrame,
  type ScreencastDuplicateState
} from './browser-screencast-frame-dedupe'
import type {
  BrowserScreencastOptions,
  PendingScreencastFrame
} from './browser-screencast-stream-types'

const BACKPRESSURE_RETRY_MS = 16

type BrowserScreencastFramePacerDeps = {
  /** Sends on the lane's CDP session: acks pace only the screencast they belong to. */
  sendCommand: (method: string, params: Record<string, unknown>) => Promise<unknown>
  options: BrowserScreencastOptions
  isClosed: () => boolean
  isStopping: () => boolean
  readZoomFactor: () => number
}

export type BrowserScreencastFramePacer = {
  queueFrame: (frame: PendingScreencastFrame, intervalMs?: number) => void
  /** Fast pre-decode duplicate check on raw CDP base64 + un-enriched metadata. */
  isDuplicateRawLiveFrame: (
    rawBase64: string,
    rawMetadata: BrowserScreencastFrameMetadata
  ) => boolean
  invalidateRawDuplicateCache: () => void
  prepareBudgetUpdate: (restarting: boolean) => PendingScreencastFrame | null
  ackFrame: (sessionId: number | undefined) => void
  paceDuplicateAck: (sessionId: number | undefined) => void
  waitForCleanMark: (mark: number, signal?: AbortSignal) => Promise<boolean>
  clearPending: (ackPending?: boolean) => void
  getSeq: () => number
}

type EmitFrameOutcome = 'emitted' | 'duplicate' | 'backpressured' | 'inactive'

export function createBrowserScreencastFramePacer(
  deps: BrowserScreencastFramePacerDeps
): BrowserScreencastFramePacer {
  const { sendCommand, options, isClosed, isStopping, readZoomFactor } = deps
  let seq = 0
  let lastFrameSentAt: number | null = null
  let lastDuplicateAckAt: number | null = null
  let pendingFrame: PendingScreencastFrame | null = null
  let lastStill: PendingScreencastFrame | null = null
  let pendingFrameTimer: ReturnType<typeof setTimeout> | null = null
  let pendingIntervalMs = 0
  const pendingDuplicateAcks: number[] = []
  let pendingDuplicateAckTimer: ReturnType<typeof setTimeout> | null = null
  let cleanMark: number | undefined
  const dupState: ScreencastDuplicateState = {
    lastEmittedImage: null,
    lastEmittedMeta: null,
    lastEmittedRawBase64: null,
    lastEmittedRawMeta: null
  }
  const cleanMarkWaiters = createCleanMarkWaiters(
    () => isClosed() || isStopping(),
    () => dupState.lastEmittedMeta?.cleanMark
  )

  const invalidateRawDuplicateCache = (): void => {
    lastStill = null
    dupState.lastEmittedRawBase64 = null
    dupState.lastEmittedRawMeta = null
  }

  const isDuplicateRawLiveFrame = (
    rawBase64: string,
    rawMetadata: BrowserScreencastFrameMetadata
  ): boolean =>
    isDuplicateRawLiveScreencastFrame(
      dupState,
      pendingFrame !== null,
      cleanMark,
      readZoomFactor(),
      rawBase64,
      rawMetadata
    )

  const ackScreencastFrame = (sessionId: number | undefined): void => {
    if (sessionId === undefined) {
      return
    }
    // Delay ACKs for throttled frames to limit Chromium encoding work.
    void sendCommand('Page.screencastFrameAck', { sessionId }).catch(() => {})
  }

  const clearPendingDuplicateAck = (ackPending = false): void => {
    const pendingSessionIds = pendingDuplicateAcks.splice(0)
    if (pendingDuplicateAckTimer) {
      clearTimeout(pendingDuplicateAckTimer)
      pendingDuplicateAckTimer = null
    }
    if (ackPending) {
      for (const pendingSessionId of pendingSessionIds) {
        ackScreencastFrame(pendingSessionId)
      }
    }
  }

  const paceDuplicateAck = (sessionId: number | undefined): void => {
    if (sessionId === undefined || isClosed() || isStopping()) {
      return
    }
    const now = Date.now()
    const lastActivityAt =
      lastFrameSentAt !== null && lastDuplicateAckAt !== null
        ? Math.max(lastFrameSentAt, lastDuplicateAckAt)
        : (lastFrameSentAt ?? lastDuplicateAckAt)
    const elapsed = lastActivityAt === null ? 0 : now - lastActivityAt
    if (
      options.minFrameIntervalMs <= 0 ||
      lastActivityAt === null ||
      elapsed >= options.minFrameIntervalMs
    ) {
      clearPendingDuplicateAck(true)
      lastDuplicateAckAt = now
      ackScreencastFrame(sessionId)
      return
    }
    // Every CDP frame consumes one credit even when sessionId repeats; hold and ACK each at the next pacing tick.
    pendingDuplicateAcks.push(sessionId)
    if (pendingDuplicateAckTimer) {
      return
    }
    pendingDuplicateAckTimer = setTimeout(
      () => {
        pendingDuplicateAckTimer = null
        const pendingSessionIds = pendingDuplicateAcks.splice(0)
        if (isClosed() || isStopping() || pendingSessionIds.length === 0) {
          return
        }
        lastDuplicateAckAt = Date.now()
        for (const pendingSessionId of pendingSessionIds) {
          ackScreencastFrame(pendingSessionId)
        }
      },
      Math.max(0, options.minFrameIntervalMs - elapsed)
    )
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
    clearPendingDuplicateAck(ackPending)
    if (isClosed() || isStopping()) {
      cleanMarkWaiters.failAll()
    }
  }

  const emitFrame = (frame: PendingScreencastFrame): EmitFrameOutcome => {
    if (isClosed() || isStopping()) {
      return 'inactive'
    }
    // Skip re-encoding byte-identical live CDP frames while still pacing CDP ACKs.
    // Never suppress snapshot captures (sessionId === undefined), which deliver the first frame to joining/reconnecting viewers on a still page.
    if (frame.sessionId !== undefined && isDuplicateDecodedScreencastFrame(dupState, frame)) {
      if (frame.rawBase64 !== undefined && frame.rawMetadata !== undefined) {
        dupState.lastEmittedRawBase64 = frame.rawBase64
        dupState.lastEmittedRawMeta = frame.rawMetadata
      }
      return 'duplicate'
    }
    lastFrameSentAt = Date.now()
    const accepted = options.onFrame(
      encodeBrowserScreencastFrame({
        opcode: BrowserScreencastOpcode.Frame,
        seq: seq++,
        format: options.format,
        metadata: frame.metadata,
        image: frame.image
      }),
      frame.sharpStill ? frame.image.byteLength : undefined
    )
    if (accepted !== false) {
      dupState.lastEmittedImage = frame.image
      dupState.lastEmittedMeta = frame.metadata
      if (frame.rawBase64 !== undefined && frame.rawMetadata !== undefined) {
        dupState.lastEmittedRawBase64 = frame.rawBase64
        dupState.lastEmittedRawMeta = frame.rawMetadata
      } else if (!frame.sharpStill) {
        // Keep matching duplicate repaints against the live image a still replaces.
        invalidateRawDuplicateCache()
      }
      return 'emitted'
    }
    return 'backpressured'
  }

  const dispatchFrame = (frame: PendingScreencastFrame): void => {
    const outcome = emitFrame(frame)
    if (outcome === 'emitted') {
      clearPendingDuplicateAck(true)
      ackScreencastFrame(frame.sessionId)
      cleanMarkWaiters.notify(frame.metadata.cleanMark)
    } else if (outcome === 'duplicate') {
      paceDuplicateAck(frame.sessionId)
    } else if (outcome === 'backpressured') {
      clearPendingDuplicateAck(true)
      pendingFrame = frame
      schedulePendingFrameRetry()
    }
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
      dispatchFrame(latest)
    }, BACKPRESSURE_RETRY_MS)
  }

  const queueFrame = (
    rawFrame: PendingScreencastFrame,
    intervalMs = options.minFrameIntervalMs
  ): void => {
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
    lastStill = frame.sharpStill ? frame : null
    const now = Date.now()
    const elapsed = lastFrameSentAt === null ? 0 : now - lastFrameSentAt
    if (intervalMs <= 0 || lastFrameSentAt === null || elapsed >= intervalMs) {
      // Preserve any pending duplicate ACK pacing when this frame is itself a duplicate.
      const pending = pendingFrame
      pendingFrame = null
      if (pendingFrameTimer) {
        clearTimeout(pendingFrameTimer)
        pendingFrameTimer = null
      }
      ackScreencastFrame(pending?.sessionId)
      dispatchFrame(frame)
      return
    }

    // Retain the newest throttled frame: a static page may never emit another.
    // Replaced frames also consume a credit each, even within the same CDP session.
    paceDuplicateAck(pendingFrame?.sessionId)
    pendingFrame = frame
    if (pendingFrameTimer) {
      if (pendingIntervalMs <= intervalMs) {
        return
      }
      clearTimeout(pendingFrameTimer)
    }
    pendingIntervalMs = intervalMs
    pendingFrameTimer = setTimeout(
      () => {
        pendingFrameTimer = null
        const latest = pendingFrame
        pendingFrame = null
        if (isClosed() || isStopping() || !latest) {
          return
        }
        dispatchFrame(latest)
      },
      Math.max(0, intervalMs - elapsed)
    )
  }

  return {
    queueFrame,
    isDuplicateRawLiveFrame,
    invalidateRawDuplicateCache,
    prepareBudgetUpdate: (restarting) => {
      const fallback = lastStill
      // Keep the last scroll position if only the still limit or pacing changed.
      if (restarting || pendingFrame?.sharpStill) {
        clearPendingFrameTimer(true)
      }
      invalidateRawDuplicateCache()
      return fallback
    },
    ackFrame: ackScreencastFrame,
    paceDuplicateAck,
    waitForCleanMark: cleanMarkWaiters.wait,
    clearPending: clearPendingFrameTimer,
    getSeq: () => seq
  }
}
