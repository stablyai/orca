import { screencastHostViewportSize } from './browser-screencast-guest-view-limit'
import { captureOffscreenPage } from '../../backends/offscreen-page-viewport-capture-gate'
import { Buffer } from 'node:buffer'
import { nativeImage, type Debugger, type NativeImage, type WebContents } from 'electron'
import type { BrowserScreencastFrameMetadata } from '#shared/browser/screencast/browser-screencast-protocol'
import {
  createDeferredCleanMarkTracker,
  isCleanMarkExpired,
  type CleanMarkDeadline
} from './browser-screencast-clean-frame'
import { readBrowserScreencastImageSize } from './browser-screencast-image-size'
import { runDebuggerCommandWithTimeout } from './browser-screencast-debugger-command'
import { holdPaintUntilCdpCaptureSettles } from '../debugger/guest-paint-hold'
import type {
  BrowserScreencastFrameBudget,
  BrowserScreencastOptions,
  PendingScreencastFrame,
  ScreencastImageSize
} from './browser-screencast-stream-types'
import { captureScreencastCdpScreenshot } from './browser-screencast-cdp-screenshot'
import { positiveInteger, scaleSnapshotToFit } from './browser-screencast-viewport-fit'
import {
  captureScreencastNativePageImage,
  hasActiveScreencastOffscreenCapture
} from './browser-screencast-offscreen-capture'

// Bound capture time so queued viewport updates and stop can proceed.
const SNAPSHOT_CAPTURE_TIMEOUT_MS = 10_000
// Clean-frame native capture leaves room for CDP fallback inside the remote clean-frame budget.
const CLEAN_FRAME_NATIVE_CAPTURE_TIMEOUT_MS = 2_000
const LAYOUT_METRICS_TIMEOUT_MS = 1_000
const MAX_UNCONFIRMED_APPLY_RETRIES = 3
// Let Chromium deliver its first frame before capturing the same page.
const FIRST_FRAME_GRACE_MS = 66
const STILL_JPEG_QUALITY = 88
const STILL_PIXEL_LIMIT = 2_500_000

function encodeSnapshot(
  image: NativeImage,
  options: BrowserScreencastOptions,
  still: boolean,
  lowered: boolean
): Buffer {
  const limit = options.maxStillFrameBytes
  if (still && options.format === 'jpeg' && limit) {
    const { width, height } = image.getSize()
    const scale = Math.min(1, Math.sqrt(STILL_PIXEL_LIMIT / (width * height)))
    const capture = scale < 1 ? image.resize({ width: Math.floor(width * scale) }) : image
    // On a congested stream keep the extra pixels without delaying the next swipe with a larger JPEG.
    const quality = lowered ? options.quality : Math.max(options.quality, STILL_JPEG_QUALITY)
    const sharp = capture.toJPEG(quality)
    if (sharp.byteLength > 0 && sharp.byteLength <= limit) {
      return sharp
    }
    // Estimate a fitting area from the JPEG before falling back to live resolution.
    const retryScale = sharp.byteLength > limit ? scale * Math.sqrt(limit / sharp.byteLength) : 0
    if (width * retryScale > options.maxWidth || height * retryScale > options.maxHeight) {
      const retryWidth = Math.ceil(width * retryScale)
      const resized =
        retryWidth === width ? image : image.resize({ width: retryWidth, quality: 'better' })
      const retry = resized.toJPEG(options.quality)
      if (retry.byteLength > 0 && retry.byteLength <= limit) {
        return retry
      }
    }
  }
  return encodeLiveSnapshot(image, options)
}

// Avoid copying dedicated large PNG/JPEG allocations while still detaching slices of Node's shared pool.
function detachedBytes(buffer: Buffer): Uint8Array {
  return buffer.buffer.byteLength === buffer.byteLength ? buffer : new Uint8Array(buffer)
}

function encodeLiveSnapshot(image: NativeImage, options: BrowserScreencastOptions): Buffer {
  const capture = scaleSnapshotToFit(image, options)
  return options.format === 'png' ? capture.toPNG() : capture.toJPEG(options.quality)
}

// On a static page fit the last image to a stricter live budget if both capture methods fail.
function refitCachedStill(
  { image, metadata }: PendingScreencastFrame,
  options: BrowserScreencastOptions
): PendingScreencastFrame | null {
  try {
    const cached = nativeImage.createFromBuffer(
      Buffer.from(image.buffer, image.byteOffset, image.byteLength)
    )
    if (cached.isEmpty()) {
      return null
    }
    const bytes = encodeLiveSnapshot(cached, options)
    const size = readBrowserScreencastImageSize(bytes, options.format)
    return size
      ? {
          image: bytes,
          metadata: { ...metadata, imageWidth: size.width, imageHeight: size.height }
        }
      : null
  } catch {
    return null
  }
}

export type CleanSnapshotOptions = CleanMarkDeadline

type StillFrame = {
  metadata: BrowserScreencastFrameMetadata
  budget: BrowserScreencastFrameBudget
  lowered: boolean
  fallback?: PendingScreencastFrame | null
}

function snapshotMetadata(
  viewport: ScreencastImageSize | null,
  image: ScreencastImageSize | null,
  live: BrowserScreencastFrameMetadata | undefined,
  cleanMark: number | undefined
): BrowserScreencastFrameMetadata {
  // The CSS viewport can be much smaller than the bitmap on high-density phones.
  const device = viewport ?? image
  return {
    ...(device && { deviceWidth: device.width, deviceHeight: device.height }),
    ...(live && {
      pageScaleFactor: live.pageScaleFactor,
      scrollOffsetX: live.scrollOffsetX,
      scrollOffsetY: live.scrollOffsetY,
      offsetTop: live.offsetTop
    }),
    ...(image && { imageWidth: image.width, imageHeight: image.height }),
    ...(cleanMark === undefined ? {} : { cleanMark })
  }
}

/** Null once the clean frame's deadline has passed. */
function nativeCaptureTimeoutMs(cleanOptions: CleanSnapshotOptions | undefined): number | null {
  if (cleanOptions?.deadlineAt === undefined) {
    return SNAPSHOT_CAPTURE_TIMEOUT_MS
  }
  const remainingMs = cleanOptions.deadlineAt - Date.now()
  return remainingMs <= 0 ? null : Math.min(CLEAN_FRAME_NATIVE_CAPTURE_TIMEOUT_MS, remainingMs)
}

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
  isDeviceMetricsApplied: () => boolean
  invalidateDeviceMetrics: () => void
  /** One capture at a time per page: clipped CDP captures swap the page's emulation while they run. */
  runExclusive: <T>(capture: () => Promise<T>) => Promise<T>
}

type BrowserScreencastSnapshotCapture = {
  emitSnapshotFrame: (
    initialOnly: boolean,
    generation?: number,
    cleanMark?: number,
    cleanOptions?: CleanSnapshotOptions
  ) => Promise<boolean>
  /** Only recover from a failed capture if this is still the current page and frame. */
  emitStillFrame: (still: StillFrame, onFailure: () => void) => Promise<void>
  scheduleNavigationFrameCapture: (reason?: 'initial' | 'navigation' | 'viewport-recovery') => void
  clearNavigationCaptureTimer: () => void
  bumpGeneration: () => void
}

export function createBrowserScreencastSnapshotCapture(
  deps: BrowserScreencastSnapshotCaptureDeps
): BrowserScreencastSnapshotCapture {
  const { webContents, dbg, options, isClosed, isStopping, stopSignal, getSeq, queueFrame } = deps

  let snapshotGeneration = 0
  let generationAbort: AbortController | null = null
  const deferredCleanMarks = createDeferredCleanMarkTracker(() => isClosed() || isStopping())
  let navigationRetryCount = 0
  let navigationCaptureTimer: ReturnType<typeof setTimeout> | null = null
  let navigationCaptureGeneration: number | null = null

  const advanceGeneration = (): number => {
    snapshotGeneration += 1
    const current = generationAbort
    generationAbort = null
    current?.abort()
    return snapshotGeneration
  }

  const clearNavigationCaptureTimer = (): void => {
    if (navigationCaptureTimer) {
      clearTimeout(navigationCaptureTimer)
      navigationCaptureTimer = null
      navigationCaptureGeneration = null
    }
  }

  const scheduleNavigationFrameCapture = (
    reason: 'initial' | 'navigation' | 'viewport-recovery' = 'navigation',
    isApplyRetry = false
  ): void => {
    if (isClosed() || isStopping()) {
      return
    }
    if (reason === 'viewport-recovery' && navigationCaptureGeneration === snapshotGeneration) {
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
    clearNavigationCaptureTimer()
    const generation = advanceGeneration()
    navigationCaptureGeneration = generation
    // Static pages may finish navigation without emitting a live frame.
    navigationCaptureTimer = setTimeout(
      () => {
        navigationCaptureTimer = null
        void emitSnapshotFrame(reason === 'initial', generation).finally(() => {
          if (navigationCaptureGeneration === generation) {
            navigationCaptureGeneration = null
          }
        })
      },
      reason === 'initial' ? FIRST_FRAME_GRACE_MS : 250
    )
  }

  const isSnapshotStale = (
    initialOnly: boolean,
    generation?: number,
    resizeSignal?: AbortSignal,
    cleanOptions?: CleanSnapshotOptions
  ): boolean =>
    isClosed() ||
    isStopping() ||
    resizeSignal?.aborted === true ||
    isCleanMarkExpired(cleanOptions) ||
    (initialOnly && getSeq() > 0) ||
    (generation !== undefined && generation !== snapshotGeneration)

  const emitSnapshotFrame = (
    initialOnly: boolean,
    generation?: number,
    cleanMark?: number,
    cleanOptions?: CleanSnapshotOptions,
    still?: StillFrame
  ): Promise<boolean> => {
    // Capture resize epoch at enqueue time so superseding resizes abort queued captures immediately.
    const resizeSignal = deps.getResizeAbortSignal?.()
    if (isSnapshotStale(initialOnly, generation, resizeSignal, cleanOptions)) {
      return Promise.resolve(
        resizeSignal?.aborted === true && deferredCleanMarks.defer(cleanMark, cleanOptions)
      )
    }
    return deps.runExclusive(() =>
      captureSnapshotFrame(initialOnly, generation, cleanMark, resizeSignal, cleanOptions, still)
    )
  }

  const supersedingSignals = (
    generation: number | undefined,
    resizeSignal: AbortSignal | undefined,
    cleanOptions: CleanSnapshotOptions | undefined
  ): AbortSignal[] => {
    const generationSignal =
      generation !== undefined ? (generationAbort ??= new AbortController()).signal : undefined
    return [stopSignal, resizeSignal, generationSignal, cleanOptions?.signal].filter(
      (signal): signal is AbortSignal => signal !== undefined
    )
  }

  // Not raced with stop or short clean deadlines: a clipped capture Chromium finishes late re-applies metrics after clear.
  const captureCdpScreenshot = (encoding: BrowserScreencastOptions, isStale: () => boolean) =>
    captureScreencastCdpScreenshot(
      encoding,
      (method, params) =>
        method === 'Page.captureScreenshot'
          ? runDebuggerCommandWithTimeout(method, () =>
              holdPaintUntilCdpCaptureSettles(webContents, options.holdPaint, () =>
                captureOffscreenPage(webContents, () => dbg.sendCommand(method, params))
              )
            )
          : runDebuggerCommandWithTimeout(
              method,
              () => dbg.sendCommand(method, params),
              LAYOUT_METRICS_TIMEOUT_MS
            ),
      isStale
    )

  const captureSnapshotFrame = async (
    initialOnly: boolean,
    generation?: number,
    cleanMark?: number,
    resizeSignal?: AbortSignal,
    cleanOptions?: CleanSnapshotOptions,
    still?: StillFrame
  ): Promise<boolean> => {
    let needsConfirmedMetrics = false
    const isStale = (): boolean =>
      isSnapshotStale(initialOnly, generation, resizeSignal, cleanOptions) ||
      (needsConfirmedMetrics && !deps.isDeviceMetricsApplied())
    const bailIfStale = (): boolean | null => {
      if (!isStale()) {
        return null
      }
      if (
        needsConfirmedMetrics &&
        cleanMark === undefined &&
        !isSnapshotStale(initialOnly, generation, resizeSignal, cleanOptions)
      ) {
        scheduleNavigationFrameCapture('navigation', true)
      }
      // Carry a still-live cleanMark onto the superseding resize snapshot; aborted or expired marks never leak.
      return resizeSignal?.aborted === true && deferredCleanMarks.defer(cleanMark, cleanOptions)
    }
    const bailedAtStart = bailIfStale()
    if (bailedAtStart !== null) {
      return bailedAtStart
    }
    try {
      let image: Uint8Array | null = null
      const applied = await deps.applyDeviceMetricsOverride()
      const bailedAfterApply = bailIfStale()
      if (bailedAfterApply !== null) {
        return bailedAfterApply
      }
      if (!applied) {
        if (cleanMark === undefined) {
          scheduleNavigationFrameCapture('navigation', true)
        }
        return false
      }
      const viewportWidth = positiveInteger(options.viewportWidth)
      const viewportHeight = positiveInteger(options.viewportHeight)
      const viewport =
        viewportWidth && viewportHeight ? { width: viewportWidth, height: viewportHeight } : null
      const encoding = still ? { ...options, ...still.budget } : options
      let sharpStill = (!!still || initialOnly) && !!encoding.maxStillFrameBytes
      needsConfirmedMetrics = viewport !== null
      const offscreen = webContents.isOffscreen?.() === true
      if (viewport && typeof webContents.capturePage === 'function') {
        const timeoutMs = nativeCaptureTimeoutMs(cleanOptions)
        if (timeoutMs === null) {
          return false
        }
        const signals = supersedingSignals(generation, resizeSignal, cleanOptions)
        try {
          const hostScale = options.readHostDeviceScaleFactor?.() ?? 1
          const pageImage = await captureScreencastNativePageImage({
            webContents,
            holdPaint: options.holdPaint,
            size: screencastHostViewportSize(options, hostScale)!,
            hostDeviceScaleFactor: hostScale,
            onViewportMismatch: deps.invalidateDeviceMetrics,
            captureSignal: signals.length === 1 ? stopSignal : AbortSignal.any(signals),
            timeoutMs,
            isStale
          })
          if (pageImage && !isStale()) {
            const buffer = encodeSnapshot(pageImage, encoding, sharpStill, still?.lowered === true)
            if (buffer.byteLength > 0) {
              image = detachedBytes(buffer)
            }
          }
        } catch {
          image = null
        }
        // Recheck after capture/catch so a stop, abort, or superseding resize does not fall through into Page.captureScreenshot.
        const bailedAfterNative = bailIfStale()
        if (bailedAfterNative !== null) {
          return bailedAfterNative
        }
      }
      if (!image) {
        // Skip fallback while our own offscreen capturePage holds the lane; abandoned or foreign captures fall through.
        if (offscreen && hasActiveScreencastOffscreenCapture(webContents)) {
          return false
        }
        if (cleanOptions?.deadlineAt !== undefined && Date.now() >= cleanOptions.deadlineAt) {
          return false
        }
        // A failure must still reach the stale check, which hands a live clean mark to the superseding resize.
        const data = await captureCdpScreenshot(encoding, isStale).catch(() => null)
        const bailedAfterCdp = bailIfStale()
        if (bailedAfterCdp !== null) {
          return bailedAfterCdp
        }
        if (!data) {
          return false
        }
        image = detachedBytes(Buffer.from(data, 'base64'))
      }
      const bailedBeforeQueue = bailIfStale()
      if (bailedBeforeQueue !== null) {
        return bailedBeforeQueue
      }
      if (sharpStill && image.byteLength > (options.maxStillFrameBytes ?? 0)) {
        if (!initialOnly) {
          return false
        }
        // Both native and CDP fall back to live dimensions when a sharper image cannot fit.
        sharpStill = false
      }
      const effectiveCleanMark = deferredCleanMarks.resolveEffective(cleanMark)
      navigationRetryCount = 0
      const imageSize = readBrowserScreencastImageSize(image, options.format)
      queueFrame({
        metadata: snapshotMetadata(viewport, imageSize, still?.metadata, effectiveCleanMark),
        image,
        sharpStill
      })
      deferredCleanMarks.clearIfCovered(effectiveCleanMark)
      return true
    } catch {
      // Live frames can still arrive after a fallback capture fails.
      return false
    }
  }

  const emitStillFrame = async (still: StillFrame, onFailure: () => void): Promise<void> => {
    const generation = advanceGeneration()
    const resizeSignal = deps.getResizeAbortSignal?.()
    const queued = await emitSnapshotFrame(false, generation, undefined, undefined, still)
    if (queued || isSnapshotStale(false, generation, resizeSignal)) {
      return
    }
    const frame =
      still.fallback && refitCachedStill(still.fallback, { ...options, ...still.budget })
    if (frame) {
      queueFrame(frame)
    } else {
      onFailure()
    }
  }

  return {
    emitSnapshotFrame,
    emitStillFrame,
    scheduleNavigationFrameCapture: (reason) => scheduleNavigationFrameCapture(reason),
    clearNavigationCaptureTimer,
    bumpGeneration: () => void advanceGeneration()
  }
}
