import { captureOffscreenPage } from '../../backends/offscreen-page-viewport-capture-gate'
import { Buffer } from 'node:buffer'
import type { Debugger, WebContents } from 'electron'
import { readBrowserScreencastImageSize } from './browser-screencast-image-size'
import { runDebuggerCommandWithTimeout } from './browser-screencast-debugger-command'
import { holdPaintUntilCdpCaptureSettles } from '../debugger/guest-paint-hold'
import type {
  BrowserScreencastOptions,
  PendingScreencastFrame
} from './browser-screencast-stream-types'
import { positiveInteger, scaleSnapshotToFit } from './browser-screencast-viewport-fit'
import {
  captureScreencastNativePageImage,
  hasActiveScreencastOffscreenCapture
} from './browser-screencast-offscreen-capture'

// Bound capture time so queued viewport updates and stop can proceed.
const SNAPSHOT_CAPTURE_TIMEOUT_MS = 10_000
const MAX_UNCONFIRMED_APPLY_RETRIES = 3

type BrowserScreencastSnapshotCaptureDeps = {
  webContents: WebContents
  dbg: Debugger
  options: BrowserScreencastOptions
  isClosed: () => boolean
  isStopping: () => boolean
  // Stop must not wait out a capturePage a non-drawing guest leaves pending; its result is stale anyway.
  stopSignal: AbortSignal
  /** Aborts hung capturePage calls when a viewer resize supersedes them so metrics apply promptly. */
  getResizeAbortSignal?: () => AbortSignal
  getSeq: () => number
  queueFrame: (frame: PendingScreencastFrame) => void
  applyDeviceMetricsOverride: () => Promise<boolean>
  /** One capture at a time per page: clipped CDP captures swap the page's emulation while they run. */
  runExclusive: <T>(capture: () => Promise<T>) => Promise<T>
}

export type BrowserScreencastSnapshotCapture = {
  emitSnapshotFrame: (
    initialOnly: boolean,
    generation?: number,
    cleanMark?: number
  ) => Promise<void>
  /** A capture that a newer live frame makes stale, so it never replaces one. */
  emitStillFrame: () => Promise<void>
  scheduleNavigationFrameCapture: (reason?: 'navigation' | 'viewport-recovery') => void
  clearNavigationCaptureTimer: () => void
  bumpGeneration: () => void
}

export function createBrowserScreencastSnapshotCapture(
  deps: BrowserScreencastSnapshotCaptureDeps
): BrowserScreencastSnapshotCapture {
  const { webContents, dbg, options, isClosed, isStopping, stopSignal, getSeq, queueFrame } = deps
  const { applyDeviceMetricsOverride } = deps
  const { holdPaint } = options

  let snapshotGeneration = 0
  let generationAbort = new AbortController()
  let deferredCleanMark: number | undefined
  let cleanMarkRetryTimer: ReturnType<typeof setTimeout> | null = null
  let cleanMarkRetryMark: number | undefined
  let cleanMarkRetryCount = 0
  let navigationRetryCount = 0
  let navigationCaptureTimer: ReturnType<typeof setTimeout> | null = null
  let navigationCaptureGeneration: number | null = null

  const scheduleCleanMarkRetry = (mark: number): void => {
    if (cleanMarkRetryMark !== mark) {
      cleanMarkRetryMark = mark
      cleanMarkRetryCount = 0
    }
    if (isClosed() || isStopping() || cleanMarkRetryCount >= MAX_UNCONFIRMED_APPLY_RETRIES) {
      return
    }
    cleanMarkRetryCount += 1
    if (cleanMarkRetryTimer) {
      clearTimeout(cleanMarkRetryTimer)
    }
    cleanMarkRetryTimer = setTimeout(() => {
      cleanMarkRetryTimer = null
      if (!isClosed() && !isStopping()) {
        void emitSnapshotFrame(false, undefined, mark)
      }
    }, 250)
  }

  const advanceGeneration = (): number => {
    snapshotGeneration += 1
    generationAbort.abort()
    generationAbort = new AbortController()
    return snapshotGeneration
  }

  const clearNavigationCaptureTimer = (): void => {
    if (navigationCaptureTimer) {
      clearTimeout(navigationCaptureTimer)
      navigationCaptureTimer = null
      navigationCaptureGeneration = null
    }
    if ((isClosed() || isStopping()) && cleanMarkRetryTimer) {
      clearTimeout(cleanMarkRetryTimer)
      cleanMarkRetryTimer = null
    }
  }

  const scheduleNavigationFrameCapture = (
    reason: 'navigation' | 'viewport-recovery' = 'navigation',
    isApplyRetry = false
  ): void => {
    if (isClosed() || isStopping()) {
      return
    }
    if (isApplyRetry) {
      if (navigationRetryCount >= MAX_UNCONFIRMED_APPLY_RETRIES) {
        return
      }
      navigationRetryCount += 1
    } else {
      navigationRetryCount = 0
    }
    if (reason === 'viewport-recovery' && navigationCaptureGeneration === snapshotGeneration) {
      return
    }
    clearNavigationCaptureTimer()
    const generation = advanceGeneration()
    navigationCaptureGeneration = generation
    // Static pages may finish navigation without emitting a live frame.
    navigationCaptureTimer = setTimeout(() => {
      navigationCaptureTimer = null
      void emitSnapshotFrame(false, generation).finally(() => {
        if (navigationCaptureGeneration === generation) {
          navigationCaptureGeneration = null
        }
      })
    }, 250)
  }

  const isSnapshotStale = (
    initialOnly: boolean,
    generation?: number,
    resizeSignal?: AbortSignal
  ): boolean =>
    isClosed() ||
    isStopping() ||
    resizeSignal?.aborted === true ||
    (initialOnly && getSeq() > 0) ||
    (generation !== undefined && generation !== snapshotGeneration)

  const emitSnapshotFrame = (
    initialOnly: boolean,
    generation?: number,
    cleanMark?: number
  ): Promise<void> => {
    // Capture resize and generation epochs at enqueue time so superseding work aborts queued captures immediately.
    const resizeSignal = deps.getResizeAbortSignal?.()
    const generationSignal = generation !== undefined ? generationAbort.signal : undefined
    return deps.runExclusive(() =>
      captureSnapshotFrame(initialOnly, generation, cleanMark, resizeSignal, generationSignal)
    )
  }

  const captureSnapshotFrame = async (
    initialOnly: boolean,
    generation?: number,
    cleanMark?: number,
    resizeSignal?: AbortSignal,
    generationSignal?: AbortSignal
  ): Promise<void> => {
    const deferCleanMark = (): void => {
      if (cleanMark !== undefined && !isClosed() && !isStopping()) {
        deferredCleanMark =
          deferredCleanMark === undefined ? cleanMark : Math.max(deferredCleanMark, cleanMark)
      }
    }
    const bailIfStale = (): boolean => {
      if (!isSnapshotStale(initialOnly, generation, resizeSignal)) {
        return false
      }
      deferCleanMark()
      return true
    }
    if (bailIfStale()) {
      return
    }
    try {
      let image: Uint8Array | null = null
      const applied = await applyDeviceMetricsOverride()
      if (bailIfStale()) {
        return
      }
      if (!applied) {
        deferCleanMark()
        // Keep clean-mark retries generationless so live frames cannot cancel a Grab clean capture.
        if (cleanMark !== undefined) {
          scheduleCleanMarkRetry(cleanMark)
        } else {
          scheduleNavigationFrameCapture('navigation', true)
        }
        return
      }
      navigationRetryCount = 0
      const viewportWidth = positiveInteger(options.viewportWidth)
      const viewportHeight = positiveInteger(options.viewportHeight)
      const offscreen = webContents.isOffscreen?.() === true
      const signals = [stopSignal, resizeSignal, generationSignal].filter(
        (signal): signal is AbortSignal => signal !== undefined
      )
      const captureSignal = signals.length === 1 ? stopSignal : AbortSignal.any(signals)
      if (viewportWidth && viewportHeight && typeof webContents.capturePage === 'function') {
        try {
          const nativeImage = await captureScreencastNativePageImage({
            webContents,
            holdPaint,
            viewportWidth,
            viewportHeight,
            captureSignal,
            timeoutMs: SNAPSHOT_CAPTURE_TIMEOUT_MS,
            isStale: () => isSnapshotStale(initialOnly, generation, resizeSignal)
          })
          if (nativeImage && !isSnapshotStale(initialOnly, generation, resizeSignal)) {
            const capture = scaleSnapshotToFit(nativeImage, options)
            const buffer =
              options.format === 'png' ? capture.toPNG() : capture.toJPEG(options.quality)
            if (buffer.byteLength > 0) {
              // Avoid copying dedicated large PNG/JPEG allocations while still detaching slices of Node's shared pool.
              image =
                buffer.buffer.byteLength === buffer.byteLength ? buffer : new Uint8Array(buffer)
            }
          }
        } catch {
          image = null
        }
        // Recheck after capture/catch so a stop or superseding resize does not fall through into Page.captureScreenshot.
        if (bailIfStale()) {
          return
        }
      }
      if (!image) {
        // Skip fallback while our own offscreen capturePage holds the lane; abandoned or foreign captures fall through.
        if (offscreen && hasActiveScreencastOffscreenCapture(webContents)) {
          deferCleanMark()
          return
        }
        const clip =
          viewportWidth && viewportHeight
            ? { x: 0, y: 0, width: viewportWidth, height: viewportHeight, scale: 1 }
            : undefined
        const screenshotParams = {
          format: options.format,
          ...(options.format === 'jpeg' ? { quality: options.quality } : {}),
          // Keep fallback frames in the live viewport's coordinate space under mobile emulation and DPR.
          ...(clip ? { clip } : {}),
          captureBeyondViewport: false
        }
        // Not raced with stop: a clipped capture Chromium finishes late re-applies the phone metrics after the clear.
        const result = await runDebuggerCommandWithTimeout('Page.captureScreenshot', () =>
          holdPaintUntilCdpCaptureSettles(webContents, holdPaint, () =>
            captureOffscreenPage(webContents, () =>
              dbg.sendCommand('Page.captureScreenshot', screenshotParams)
            )
          )
        )
        if (bailIfStale()) {
          return
        }
        const payload =
          result && typeof result === 'object' ? (result as Record<string, unknown>) : {}
        const data = typeof payload.data === 'string' ? payload.data : null
        if (!data) {
          deferCleanMark()
          return
        }
        const decoded = Buffer.from(data, 'base64')
        image = decoded.buffer.byteLength === decoded.byteLength ? decoded : new Uint8Array(decoded)
      }
      if (bailIfStale()) {
        return
      }
      const effectiveCleanMark =
        cleanMark !== undefined && deferredCleanMark !== undefined
          ? Math.max(cleanMark, deferredCleanMark)
          : (cleanMark ?? deferredCleanMark)
      const imageSize = readBrowserScreencastImageSize(image, options.format)
      const baseMetadata =
        viewportWidth && viewportHeight
          ? { deviceWidth: viewportWidth, deviceHeight: viewportHeight }
          : imageSize
            ? { deviceWidth: imageSize.width, deviceHeight: imageSize.height }
            : {}
      queueFrame({
        // Include dimensions so mobile clients do not stretch static-page fallback frames.
        metadata: {
          ...baseMetadata,
          ...(imageSize ? { imageWidth: imageSize.width, imageHeight: imageSize.height } : {}),
          ...(effectiveCleanMark === undefined ? {} : { cleanMark: effectiveCleanMark })
        },
        image
      })
      if (
        deferredCleanMark !== undefined &&
        effectiveCleanMark !== undefined &&
        effectiveCleanMark >= deferredCleanMark
      ) {
        deferredCleanMark = undefined
      }
      if (effectiveCleanMark !== undefined) {
        cleanMarkRetryMark = undefined
        cleanMarkRetryCount = 0
        if (cleanMarkRetryTimer) {
          clearTimeout(cleanMarkRetryTimer)
          cleanMarkRetryTimer = null
        }
      }
    } catch {
      deferCleanMark()
      // Live frames can still arrive after a fallback capture fails.
    }
  }

  return {
    emitSnapshotFrame,
    emitStillFrame: () => emitSnapshotFrame(false, advanceGeneration()),
    scheduleNavigationFrameCapture: (reason) => scheduleNavigationFrameCapture(reason),
    clearNavigationCaptureTimer,
    bumpGeneration: () => void advanceGeneration()
  }
}
