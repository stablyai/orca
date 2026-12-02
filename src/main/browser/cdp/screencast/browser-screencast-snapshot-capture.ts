import { captureOffscreenPage } from '../../backends/offscreen-page-viewport-capture-gate'
import { Buffer } from 'node:buffer'
import type { Debugger, WebContents } from 'electron'
import { readBrowserScreencastImageSize } from './browser-screencast-image-size'
import { runDebuggerCommandWithTimeout } from './browser-screencast-debugger-command'
import {
  holdPaintUntilCdpCaptureSettles,
  holdPaintUntilSettled
} from '../debugger/guest-paint-hold'
import type {
  BrowserScreencastOptions,
  PendingScreencastFrame
} from './browser-screencast-stream-types'
import { positiveInteger, scaleSnapshotToFit } from './browser-screencast-viewport-fit'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { waitForPromiseWithAbortGrace } from '../../../../shared/concurrency/abort-signal-reason'

// Bound capture time so queued viewport updates and stop can proceed.
const SNAPSHOT_CAPTURE_TIMEOUT_MS = 10_000
// Gives slow-but-drawing offscreen capturePage calls time to settle before the 1s gate (Linux/Windows compositor abort),
// while bounding truly hung captures well under the client's 10s viewport confirm timeout.
const OFFSCREEN_CAPTURE_ABORT_GRACE_MS = 4_000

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
  applyDeviceMetricsOverride: () => Promise<void>
  /** One capture at a time per page: clipped CDP captures swap the page's emulation while they run. */
  runExclusive: (capture: () => Promise<void>) => Promise<void>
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
  let deferredCleanMark: number | undefined
  let navigationCaptureTimer: ReturnType<typeof setTimeout> | null = null
  let navigationCaptureGeneration: number | null = null

  const clearNavigationCaptureTimer = (): void => {
    if (navigationCaptureTimer) {
      clearTimeout(navigationCaptureTimer)
      navigationCaptureTimer = null
      navigationCaptureGeneration = null
    }
  }

  const scheduleNavigationFrameCapture = (
    reason: 'navigation' | 'viewport-recovery' = 'navigation'
  ): void => {
    if (isClosed() || isStopping()) {
      return
    }
    if (reason === 'viewport-recovery' && navigationCaptureGeneration === snapshotGeneration) {
      return
    }
    clearNavigationCaptureTimer()
    const generation = ++snapshotGeneration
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
    // Capture the resize epoch at enqueue time so a resize arriving while queued supersedes this capture too.
    const resizeSignal = deps.getResizeAbortSignal?.()
    return deps.runExclusive(() =>
      captureSnapshotFrame(initialOnly, generation, cleanMark, resizeSignal)
    )
  }

  const captureSnapshotFrame = async (
    initialOnly: boolean,
    generation?: number,
    cleanMark?: number,
    resizeSignal?: AbortSignal
  ): Promise<void> => {
    const deferCleanMarkIfResized = (): void => {
      if (cleanMark !== undefined && resizeSignal?.aborted && !isClosed() && !isStopping()) {
        deferredCleanMark =
          deferredCleanMark === undefined ? cleanMark : Math.max(deferredCleanMark, cleanMark)
      }
    }
    if (isSnapshotStale(initialOnly, generation, resizeSignal)) {
      deferCleanMarkIfResized()
      return
    }
    try {
      let image: Uint8Array | null = null
      await applyDeviceMetricsOverride()
      if (isSnapshotStale(initialOnly, generation, resizeSignal)) {
        deferCleanMarkIfResized()
        return
      }
      const viewportWidth = positiveInteger(options.viewportWidth)
      const viewportHeight = positiveInteger(options.viewportHeight)
      if (viewportWidth && viewportHeight && typeof webContents.capturePage === 'function') {
        try {
          const captureSignal = resizeSignal
            ? AbortSignal.any([stopSignal, resizeSignal])
            : stopSignal
          const abortGraceMs =
            webContents.isOffscreen?.() === true ? OFFSCREEN_CAPTURE_ABORT_GRACE_MS : 0
          // Prefer capturePage to avoid CDP tiling; stopped compositing can leave it pending.
          const nativeImage = await withTimeout(
            waitForPromiseWithAbortGrace(
              holdPaintUntilSettled(holdPaint, () =>
                captureOffscreenPage(webContents, () => {
                  if (isSnapshotStale(initialOnly, generation, resizeSignal)) {
                    return Promise.resolve(null)
                  }
                  return webContents.capturePage({
                    x: 0,
                    y: 0,
                    width: viewportWidth,
                    height: viewportHeight
                  })
                })
              ),
              captureSignal,
              abortGraceMs
            ),
            SNAPSHOT_CAPTURE_TIMEOUT_MS,
            null
          )
          if (isSnapshotStale(initialOnly, generation, resizeSignal)) {
            deferCleanMarkIfResized()
            return
          }
          if (nativeImage) {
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
        // Recheck after catch so a stop or superseding resize does not fall through into Page.captureScreenshot.
        if (isSnapshotStale(initialOnly, generation, resizeSignal)) {
          deferCleanMarkIfResized()
          return
        }
      }
      if (!image) {
        const screenshotParams = {
          format: options.format,
          ...(options.format === 'jpeg' ? { quality: options.quality } : {}),
          ...(viewportWidth && viewportHeight
            ? {
                // Keep fallback frames in the live viewport's coordinate space under mobile emulation and DPR.
                clip: {
                  x: 0,
                  y: 0,
                  width: viewportWidth,
                  height: viewportHeight,
                  scale: 1
                }
              }
            : {}),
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
        if (isSnapshotStale(initialOnly, generation, resizeSignal)) {
          deferCleanMarkIfResized()
          return
        }
        const payload =
          result && typeof result === 'object' ? (result as Record<string, unknown>) : {}
        const data = typeof payload.data === 'string' ? payload.data : null
        if (!data) {
          return
        }
        const decoded = Buffer.from(data, 'base64')
        image = decoded.buffer.byteLength === decoded.byteLength ? decoded : new Uint8Array(decoded)
      }
      if (isSnapshotStale(initialOnly, generation, resizeSignal)) {
        deferCleanMarkIfResized()
        return
      }
      const effectiveCleanMark =
        cleanMark === undefined
          ? deferredCleanMark
          : deferredCleanMark === undefined
            ? cleanMark
            : Math.max(cleanMark, deferredCleanMark)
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
    } catch {
      // Live frames can still arrive after a fallback capture fails.
    }
  }

  return {
    emitSnapshotFrame,
    emitStillFrame: () => emitSnapshotFrame(false, ++snapshotGeneration),
    scheduleNavigationFrameCapture,
    clearNavigationCaptureTimer,
    bumpGeneration: () => {
      snapshotGeneration += 1
    }
  }
}
