import { captureOffscreenPage } from '../../backends/offscreen-page-viewport-capture-gate'
import { Buffer } from 'node:buffer'
import { nativeImage, type Debugger, type WebContents } from 'electron'
import { BROWSER_SCREENCAST_STILL_QUALITY } from '../../../../shared/browser/screencast/browser-screencast-hd'
import type { BrowserScreencastFrameMetadata } from '../../../../shared/browser/screencast/browser-screencast-protocol'
import { encodeScreencastCapture, fitScreencastImageBytes } from './browser-screencast-image-budget'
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
import { positiveInteger } from './browser-screencast-viewport-fit'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'

// Bound capture time so queued viewport updates and stop can proceed.
const SNAPSHOT_CAPTURE_TIMEOUT_MS = 10_000
const SHARP_CAPTURE_TIMEOUT_MS = 1_200

type BrowserScreencastSnapshotCaptureDeps = {
  webContents: WebContents
  dbg: Debugger
  options: BrowserScreencastOptions
  isClosed: () => boolean
  isStopping: () => boolean
  // Stop must not wait out a capturePage a non-drawing guest leaves pending; its result is stale anyway.
  stopSignal: AbortSignal
  getSeq: () => number
  readZoomFactor: () => number
  queueFrame: (frame: PendingScreencastFrame) => void
  applyDeviceMetricsOverride: () => Promise<void>
  /** One capture at a time per page: clipped CDP captures swap the page's emulation while they run. */
  runExclusive: (capture: () => Promise<void>) => Promise<void>
}

export type BrowserScreencastSnapshotCapture = {
  emitSnapshotFrame: (initialOnly: boolean, generation?: number) => Promise<void>
  /** A capture that a newer live frame makes stale, so it never replaces one. */
  emitStillFrame: (
    generation: number,
    liveMetadata?: BrowserScreencastFrameMetadata
  ) => Promise<void>
  getGeneration: () => number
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
  let sharpCapturePending = false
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

  const isSnapshotStale = (initialOnly: boolean, generation?: number): boolean =>
    isClosed() ||
    isStopping() ||
    (initialOnly && getSeq() > 0) ||
    (generation !== undefined && generation !== snapshotGeneration)

  const emitSnapshotFrame = (initialOnly: boolean, generation?: number): Promise<void> =>
    deps.runExclusive(() => captureSnapshotFrame(initialOnly, generation))

  const captureSnapshotFrame = async (
    initialOnly: boolean,
    generation = snapshotGeneration,
    still?: { liveMetadata?: BrowserScreencastFrameMetadata }
  ): Promise<void> => {
    const sharpen = still !== undefined && options.hd === true
    if (isSnapshotStale(initialOnly, generation) || (sharpen && sharpCapturePending)) {
      return
    }
    try {
      if (!sharpen) {
        await applyDeviceMetricsOverride()
      }
      const zoomFactor = deps.readZoomFactor()
      const isStale = (): boolean =>
        isSnapshotStale(initialOnly, generation) || deps.readZoomFactor() !== zoomFactor
      if (isStale() || (still?.liveMetadata && still.liveMetadata.zoomFactor !== zoomFactor)) {
        return
      }
      const viewportWidth = positiveInteger(options.viewportWidth)
      const viewportHeight = positiveInteger(options.viewportHeight)
      const quality = sharpen
        ? Math.max(options.quality, BROWSER_SCREENCAST_STILL_QUALITY)
        : options.quality
      let image: Uint8Array | null = null
      let sourceSize: { width: number; height: number } | null = null
      if (
        (options.hd || (viewportWidth && viewportHeight)) &&
        typeof webContents.capturePage === 'function'
      ) {
        try {
          // Prefer capturePage to avoid CDP tiling; stopped compositing can leave it pending.
          const pending = holdPaintUntilSettled(holdPaint, () =>
            captureOffscreenPage(webContents, () =>
              viewportWidth && viewportHeight
                ? webContents.capturePage({
                    x: 0,
                    y: 0,
                    width: viewportWidth,
                    height: viewportHeight
                  })
                : webContents.capturePage()
            )
          )
          if (sharpen) {
            // A timed-out capture can still be waiting for Chromium to repaint.
            sharpCapturePending = true
            const release = () => {
              sharpCapturePending = false
            }
            void pending.then(release, release)
          }
          const captured = await withTimeout(
            waitForPromiseWithSignal(pending, stopSignal),
            sharpen ? SHARP_CAPTURE_TIMEOUT_MS : SNAPSHOT_CAPTURE_TIMEOUT_MS,
            null
          )
          if (isStale() || (sharpen && !captured)) {
            return
          }
          if (captured) {
            sourceSize = captured.getSize()
            const buffer = encodeScreencastCapture(captured, options, quality)
            if (buffer.byteLength > 0) {
              // Avoid copying dedicated large PNG/JPEG allocations while still detaching slices of Node's shared pool.
              image =
                buffer.buffer.byteLength === buffer.byteLength ? buffer : new Uint8Array(buffer)
            }
          }
        } catch {
          image = null
        }
      }
      if (!image) {
        if (sharpen || isStale()) {
          return
        }
        const screenshotParams = {
          format: options.format,
          ...(options.format === 'jpeg' ? { quality } : {}),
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
        if (isStale()) {
          return
        }
        const payload =
          result && typeof result === 'object' ? (result as Record<string, unknown>) : {}
        const data = typeof payload.data === 'string' ? payload.data : null
        if (!data) {
          return
        }
        const decoded = Buffer.from(data, 'base64')
        sourceSize = readBrowserScreencastImageSize(decoded, options.format)
        const bytes =
          options.hd &&
          sourceSize &&
          (sourceSize.width > options.maxWidth || sourceSize.height > options.maxHeight)
            ? encodeScreencastCapture(nativeImage.createFromBuffer(decoded), options, quality)
            : options.hd
              ? fitScreencastImageBytes(decoded, options)
              : decoded
        image = bytes.buffer.byteLength === bytes.byteLength ? bytes : new Uint8Array(bytes)
      }
      if (isStale() || image.byteLength === 0) {
        return
      }
      const imageSize = readBrowserScreencastImageSize(image, options.format)
      const deviceSize =
        viewportWidth && viewportHeight
          ? { width: viewportWidth, height: viewportHeight }
          : (sourceSize ?? imageSize)
      const baseMetadata = still?.liveMetadata ?? {
        deviceWidth: deviceSize?.width,
        deviceHeight: deviceSize?.height
      }
      queueFrame({
        // Include dimensions so mobile clients do not stretch static-page fallback frames.
        metadata: {
          ...baseMetadata,
          zoomFactor,
          ...(imageSize ? { imageWidth: imageSize.width, imageHeight: imageSize.height } : {})
        },
        image
      })
    } catch {
      // Live frames can still arrive after a fallback capture fails.
    }
  }

  return {
    emitSnapshotFrame,
    emitStillFrame: (generation, liveMetadata) =>
      deps.runExclusive(() => captureSnapshotFrame(false, generation, { liveMetadata })),
    getGeneration: () => snapshotGeneration,
    scheduleNavigationFrameCapture,
    clearNavigationCaptureTimer,
    bumpGeneration: () => {
      snapshotGeneration += 1
    }
  }
}
