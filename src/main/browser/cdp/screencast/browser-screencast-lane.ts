import type { Debugger, WebContents } from 'electron'
import {
  detachOrcaPageSession,
  type GuestSessionCdpSender
} from '../input/guest-frame-input-sessions'
import type { BrowserScreencastFrameMetadata } from '#shared/browser/screencast/browser-screencast-protocol'
import { holdBrowserPinchZoom } from '../../guest-lifecycle/input/browser-pinch-zoom'
import { runDebuggerCommandWithTimeout } from './browser-screencast-debugger-command'
import { createBrowserScreencastFrameHandler } from './browser-screencast-cdp-events'
import { createBrowserScreencastFramePacer } from './browser-screencast-frame-pacer'
import { createBrowserScreencastMotionQuality } from './browser-screencast-motion-quality'
import {
  createBrowserScreencastSnapshotCapture,
  type CleanSnapshotOptions
} from './browser-screencast-snapshot-capture'
import type {
  BrowserScreencastFrameBudget,
  BrowserScreencastLane,
  BrowserScreencastOptions,
  BrowserScreencastViewport,
  PendingScreencastFrame
} from './browser-screencast-stream-types'

type BrowserScreencastLaneDeps = {
  webContents: WebContents
  dbg: Debugger
  /** A CDP session of its own; undefined runs on the stream's session. */
  cdpSessionId: string | undefined
  options: BrowserScreencastOptions
  isStreamClosed: () => boolean
  isStreamStopping: () => boolean
  streamStopSignal: AbortSignal
  getResizeAbortSignal?: () => AbortSignal
  /** Runs after the stream's queued viewport and budget changes. */
  enqueue: (work: () => Promise<void>) => Promise<void>
  readZoomFactor: () => number
  applyDeviceMetricsOverride: () => Promise<boolean>
  isDeviceMetricsApplied: (viewport: BrowserScreencastViewport) => boolean
  invalidateDeviceMetrics: () => void
  runExclusiveCapture: <T>(capture: () => Promise<T>) => Promise<T>
  observeGuestViewSize: (metadata: BrowserScreencastFrameMetadata) => boolean
  sendPageCommand: GuestSessionCdpSender
  onStopped: () => void
}

export type BrowserScreencastLaneController = {
  handle: BrowserScreencastLane
  cdpSessionId: string | undefined
  start: () => Promise<void>
  handleFrame: (params: unknown) => void
  scheduleNavigationFrameCapture: () => void
  /** Sends a frame captured from now on, tagged with the mark. Resolves true once emitted. */
  emitCleanFrame: (cleanMark: number, cleanOptions?: CleanSnapshotOptions) => Promise<boolean>
  /** The viewport changed: drop frames of the old layout and send the new one. */
  reemulate: () => Promise<void>
  setViewport: (viewport: BrowserScreencastViewport) => void
  getSeq: () => number
  isStopped: () => boolean
  /** The stream closed: its CDP sessions are gone, so only local state is cleared. */
  close: () => void
}

function createLaneEncoder(
  { dbg, cdpSessionId, options }: BrowserScreencastLaneDeps,
  isInactive: () => boolean
) {
  const sendCommand = (method: string, params: Record<string, unknown> = {}): Promise<unknown> =>
    runDebuggerCommandWithTimeout(method, () =>
      cdpSessionId === undefined
        ? dbg.sendCommand(method, params)
        : dbg.sendCommand(method, params, cdpSessionId)
    )

  const startScreencast = (): Promise<unknown> =>
    sendCommand('Page.startScreencast', {
      format: options.format,
      quality: options.quality,
      maxWidth: options.maxWidth,
      maxHeight: options.maxHeight,
      everyNthFrame: options.everyNthFrame
    })

  const restartScreencast = async (onStartFailure?: () => void): Promise<void> => {
    if (isInactive()) {
      return
    }
    try {
      // Chromium rejects Page.startScreencast while the previous encoder is active.
      await sendCommand('Page.stopScreencast')
      if (isInactive()) {
        return
      }
      try {
        await startScreencast()
      } catch (error) {
        if (!onStartFailure || isInactive()) {
          throw error
        }
        onStartFailure()
        await startScreencast()
      }
    } catch (error) {
      if (!isInactive()) {
        const report = options.onLaneError ?? options.onError
        report?.('Could not restart the browser stream.')
      }
      throw error
    }
  }

  return { sendCommand, startScreencast, restartScreencast }
}

export function createBrowserScreencastLane(
  deps: BrowserScreencastLaneDeps
): BrowserScreencastLaneController {
  const { webContents, dbg, cdpSessionId, options, enqueue } = deps
  const releasePinchZoom = holdBrowserPinchZoom(webContents)
  let stopping = false
  let closed = false
  const stopRequested = new AbortController()
  const isClosed = (): boolean => closed || deps.isStreamClosed()
  const isStopping = (): boolean => stopping || deps.isStreamStopping()
  const isInactive = (): boolean => isClosed() || isStopping()
  const { sendCommand, startScreencast, restartScreencast } = createLaneEncoder(deps, isInactive)
  const framePacer = createBrowserScreencastFramePacer({
    sendCommand,
    options,
    isClosed,
    isStopping,
    readZoomFactor: deps.readZoomFactor
  })
  const snapshotCapture = createBrowserScreencastSnapshotCapture({
    webContents,
    dbg,
    options,
    isClosed,
    isStopping,
    stopSignal: AbortSignal.any([deps.streamStopSignal, stopRequested.signal]),
    getResizeAbortSignal: deps.getResizeAbortSignal,
    getSeq: framePacer.getSeq,
    queueFrame: framePacer.queueFrame,
    applyDeviceMetricsOverride: deps.applyDeviceMetricsOverride,
    isDeviceMetricsApplied: () => deps.isDeviceMetricsApplied(options),
    invalidateDeviceMetrics: deps.invalidateDeviceMetrics,
    runExclusive: deps.runExclusiveCapture
  })
  let latestLiveFrame: BrowserScreencastFrameMetadata | null = null
  const sendStill = async (
    metadata: BrowserScreencastFrameMetadata,
    budget: BrowserScreencastFrameBudget,
    fallback?: PendingScreencastFrame | null
  ): Promise<void> => {
    const current = latestLiveFrame
    const queued = await snapshotCapture.emitStillFrame({
      metadata,
      budget,
      lowered: motionQuality.isLowered(),
      fallback
    })
    if (
      queued ||
      current !== latestLiveFrame ||
      isInactive() ||
      deps.getResizeAbortSignal?.().aborted
    ) {
      return
    }
    motionQuality.onStillFailed()
    if (!current) {
      snapshotCapture.scheduleNavigationFrameCapture()
    }
  }
  const motionQuality = createBrowserScreencastMotionQuality({
    options,
    isBacklogged: () => latestLiveFrame !== null && options.isViewerBacklogged?.() === true,
    restartScreencast: (fallback) =>
      void enqueue(() => restartScreencast(fallback)).catch(() => {}),
    sendSharpFrame: (metadata, budget) => {
      void enqueue(async () => {
        if (latestLiveFrame === metadata && !isInactive()) {
          await sendStill(metadata, budget)
        }
      })
    }
  })
  const handleFrame = createBrowserScreencastFrameHandler({
    options,
    isClosed,
    isStopping,
    queueFrame: (frame) => {
      const interval = motionQuality.noteLiveFrame(frame.metadata, latestLiveFrame)
      latestLiveFrame = frame.metadata
      framePacer.queueFrame(frame, interval)
    },
    isDuplicateRawLiveFrame: framePacer.isDuplicateRawLiveFrame,
    ackScreencastFrame: framePacer.ackFrame,
    ackDuplicateScreencastFrame: framePacer.paceDuplicateAck,
    scheduleNavigationFrameCapture: (reason) => {
      latestLiveFrame = null
      if (reason === 'viewport-recovery') {
        deps.invalidateDeviceMetrics?.()
      }
      snapshotCapture.scheduleNavigationFrameCapture(reason)
    },
    clearNavigationCaptureTimer: snapshotCapture.clearNavigationCaptureTimer,
    bumpSnapshotGeneration: snapshotCapture.bumpGeneration,
    observeGuestViewSize: deps.observeGuestViewSize
  })

  const close = (): void => {
    if (closed) {
      return
    }
    closed = true
    releasePinchZoom()
    motionQuality.dispose()
    snapshotCapture.clearNavigationCaptureTimer()
    framePacer.clearPending()
    framePacer.invalidateRawDuplicateCache()
    deps.onStopped()
  }

  const handle: BrowserScreencastLane = {
    updateFrameBudget: (budget: BrowserScreencastFrameBudget) =>
      enqueue(async () => {
        if (isInactive()) {
          return
        }
        const metadata = latestLiveFrame
        const fallback = framePacer.getLastStill()
        latestLiveFrame = null
        snapshotCapture.bumpGeneration()
        framePacer.clearPending(true)
        framePacer.invalidateRawDuplicateCache()
        // A stricter viewer may need a fresh image even when the encoder stays live.
        const restart = motionQuality.setFullBudget(budget)
        await (restart ? restartScreencast() : sendStill(metadata ?? {}, budget, fallback))
      }),
    stop: () => {
      if (isClosed() || stopping) {
        return
      }
      stopping = true
      stopRequested.abort()
      motionQuality.dispose()
      snapshotCapture.bumpGeneration()
      snapshotCapture.clearNavigationCaptureTimer()
      framePacer.clearPending(true)
      void enqueue(async () => {
        if (deps.isStreamClosed()) {
          return
        }
        // Detaching another session ends its screencast with it.
        await (cdpSessionId === undefined
          ? sendCommand('Page.stopScreencast').catch(() => {})
          : detachOrcaPageSession(webContents, deps.sendPageCommand, cdpSessionId))
      }).finally(close)
    }
  }

  return {
    handle,
    cdpSessionId,
    start: async () => {
      await startScreencast()
      if (options.maxStillFrameBytes) {
        if (framePacer.getSeq() === 0) {
          snapshotCapture.scheduleNavigationFrameCapture('initial')
        }
        return
      }
      void enqueue(async () => {
        await snapshotCapture.emitSnapshotFrame(true)
      })
    },
    handleFrame,
    scheduleNavigationFrameCapture: () => {
      latestLiveFrame = null
      framePacer.invalidateRawDuplicateCache()
      snapshotCapture.scheduleNavigationFrameCapture()
    },
    emitCleanFrame: async (cleanMark, cleanOptions) => {
      if (isInactive() || cleanOptions?.signal?.aborted) {
        return false
      }
      let queued = false
      await enqueue(async () => {
        if (isInactive() || cleanOptions?.signal?.aborted) {
          return
        }
        queued = await snapshotCapture.emitSnapshotFrame(false, undefined, cleanMark, cleanOptions)
      })
      if (!queued || isInactive() || cleanOptions?.signal?.aborted) {
        return false
      }
      return framePacer.waitForCleanMark(cleanMark, cleanOptions?.signal)
    },
    reemulate: async () => {
      if (isInactive()) {
        return
      }
      snapshotCapture.bumpGeneration()
      snapshotCapture.clearNavigationCaptureTimer()
      framePacer.clearPending(true)
      // initialOnly would skip metrics updates once this lane has emitted a frame.
      await snapshotCapture.emitSnapshotFrame(false)
    },
    setViewport: (viewport) => {
      latestLiveFrame = null
      Object.assign(options, viewport)
      framePacer.invalidateRawDuplicateCache()
    },
    getSeq: framePacer.getSeq,
    isStopped: () => isClosed() || stopping,
    close
  }
}
