import { captureOffscreenPage } from '../../backends/offscreen-page-viewport-capture-gate'
import {
  holdPaintUntilCdpCaptureSettles,
  holdPaintUntilSettled,
  tryInvalidateGuest,
  type CapturePaintHold
} from '../debugger/guest-paint-hold'
import { BrowserWindow, type WebContents } from 'electron'
import { sendGuestCdpCommand } from '../debugger/guest-cdp-command'
import {
  assertRemoteCliPageAccess,
  readRemoteCliAdmittedPage
} from '../../routing/input-ownership/remote-cli-page-admission'
import { readCaptureViewport, type CaptureViewport, type WindowDipSize } from './cdp-capture-scale'
import { runSerializedClippedCapture } from './cdp-clipped-capture-queue'
import { withTimeout } from './cdp-command-timeout'
import { isRecord } from '#shared/validation/record'

export { withTimeout }

export const SCREENSHOT_TIMEOUT_MS = 8000
// Probe offsets leave time for the original capture to finish before the deadline.
const FRAME_PROBE_OFFSETS_MS = [250, 750, 1750, 3750]
// No clip: the probe's frame answers the pending capture too, and a clip shifts it by scrollY.
const FRAME_PROBE_PARAMS = { format: 'jpeg', quality: 1 }
const FALLBACK_CAPTURE_TIMEOUT_MS = 1000
const OPTIONAL_MEASURE_TIMEOUT_MS = 1000
export const SCREENSHOT_TIMEOUT_MESSAGE =
  'Screenshot timed out — the browser page did not draw a frame.'

function applyFallbackClip(
  image: Electron.NativeImage,
  params: Record<string, unknown> | undefined
): Electron.NativeImage | null {
  if (params?.captureBeyondViewport) {
    // capturePage() only captures the painted viewport.
    return null
  }

  const clip = params?.clip
  if (!clip || typeof clip !== 'object') {
    return image
  }
  const clipRect = clip as Record<string, unknown>

  const x = typeof clipRect.x === 'number' ? clipRect.x : Number.NaN
  const y = typeof clipRect.y === 'number' ? clipRect.y : Number.NaN
  const width = typeof clipRect.width === 'number' ? clipRect.width : Number.NaN
  const height = typeof clipRect.height === 'number' ? clipRect.height : Number.NaN
  const scale =
    typeof clipRect.scale === 'number' && Number.isFinite(clipRect.scale) && clipRect.scale > 0
      ? clipRect.scale
      : 1

  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
    return null
  }

  const cropRect = {
    x: Math.round(x * scale),
    y: Math.round(y * scale),
    width: Math.round(width * scale),
    height: Math.round(height * scale)
  }
  const imageSize = image.getSize()
  if (
    cropRect.x < 0 ||
    cropRect.y < 0 ||
    cropRect.width <= 0 ||
    cropRect.height <= 0 ||
    cropRect.x + cropRect.width > imageSize.width ||
    cropRect.y + cropRect.height > imageSize.height
  ) {
    return null
  }

  return image.crop(cropRect)
}

function encodeNativeImageScreenshot(
  image: Electron.NativeImage,
  params: Record<string, unknown> | undefined
): { data: string } | null {
  if (image.isEmpty()) {
    return null
  }

  const clippedImage = applyFallbackClip(image, params)
  if (!clippedImage || clippedImage.isEmpty()) {
    return null
  }

  const format = params?.format === 'jpeg' ? 'jpeg' : 'png'
  const quality = normalizeQuality(params?.quality)
  const buffer = format === 'jpeg' ? clippedImage.toJPEG(quality ?? 90) : clippedImage.toPNG()
  return { data: buffer.toString('base64') }
}

function normalizeQuality(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(100, Math.round(value)))
    : undefined
}

// Undrawn pages can leave captures pending; cheap probes trigger a frame for the original request.
export function captureUntilDrawn(
  webContents: WebContents,
  params: Record<string, unknown>,
  holdPaint: CapturePaintHold,
  timeoutMs = SCREENSHOT_TIMEOUT_MS
): Promise<{ data: string } | null> {
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (settle: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(deadline)
      clearProbes()
      settle()
    }
    const checkAccess = (): boolean => {
      if (webContents.isDestroyed()) {
        finish(() => reject(new Error('WebContents destroyed')))
        return false
      }
      if (!webContents.debugger.isAttached()) {
        finish(() => reject(new Error('Debugger detached')))
        return false
      }
      try {
        // Recheck access because navigation can leave the SSH host’s admitted pages between probes.
        assertRemoteCliPageAccess(webContents.id)
      } catch (error) {
        finish(() => reject(error))
        return false
      }
      return true
    }
    const send = (
      requestParams: Record<string, unknown>
    ): Promise<{ data?: string } | undefined> | null => {
      if (!checkAccess()) {
        return null
      }
      // Invalidating right before a clipped capture queues an unclipped y=0 repaint that can answer it.
      if (!requestParams.clip && !requestParams.captureBeyondViewport) {
        tryInvalidateGuest(webContents)
      }
      return holdPaintUntilCdpCaptureSettles(webContents, holdPaint, () =>
        sendGuestCdpCommand(webContents, 'Page.captureScreenshot', requestParams)
      ).then((result) => {
        const data = isRecord(result) ? result.data : undefined
        return typeof data === 'string' ? { data } : undefined
      })
    }
    const deadline = setTimeout(() => finish(() => resolve(null)), timeoutMs)
    let probes: NodeJS.Timeout[] = []
    const clearProbes = (): void => {
      probes.forEach(clearTimeout)
      probes = []
    }
    const onCaptureResult = (result: { data?: string } | undefined): void =>
      finish(() => resolve(result?.data ? { data: result.data } : null))
    const onCaptureError = (error: unknown): void =>
      finish(() => reject(error instanceof Error ? error : new Error(String(error))))
    const webview = !webContents.isDestroyed() && webContents.getType() === 'webview'
    if (params.clip || params.captureBeyondViewport) {
      const repaint = (): void => {
        clearProbes()
        probes = FRAME_PROBE_OFFSETS_MS.map((ms) =>
          setTimeout(
            () => !settled && checkAccess() && tryInvalidateGuest(webContents, webview),
            ms
          )
        )
      }
      // Prime at the same clip so CopyFromSurface does not read a stale y=0 frame, and serialize
      // per WebContents until each native capture settles so two clipped captures never overlap.
      runSerializedClippedCapture({
        target: webContents,
        isSettled: () => settled,
        sendProbe: () => send({ ...params, format: 'jpeg', quality: 1 }),
        sendCapture: () => send(params),
        onProbeStarted: repaint,
        onCaptureStarted: webview ? repaint : clearProbes,
        onResult: onCaptureResult,
        onError: onCaptureError
      })
    } else {
      probes = FRAME_PROBE_OFFSETS_MS.map((offsetMs) =>
        setTimeout(() => {
          send(FRAME_PROBE_PARAMS)?.catch(() => {})
          // The plain invalidate() in send() doesn't make a webview draw.
          tryInvalidateGuest(webContents, webview)
        }, offsetMs)
      )
      send(params)?.then(onCaptureResult, onCaptureError)
    }
  })
}

/** DIP size of the host window a webview guest draws into; top-level pages resize for capture. */
function readHostWindowDipSize(webContents: WebContents): WindowDipSize | null {
  try {
    const host = webContents.hostWebContents
    const window = host && !host.isDestroyed() ? BrowserWindow.fromWebContents(host) : null
    if (!window || window.isDestroyed()) {
      return null
    }
    const normal = window.isMinimized() ? window.getNormalBounds() : null
    const [width, height] = normal ? [normal.width, normal.height] : window.getContentSize()
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
      return null
    }
    return { width, height }
  } catch {
    return null
  }
}

/** Reads what a capture may ask for; layout and script answer before the page draws. */
export async function measureCaptureViewport(
  webContents: WebContents,
  timeoutMs = SCREENSHOT_TIMEOUT_MS
): Promise<CaptureViewport | null> {
  const deadline = Date.now() + timeoutMs
  const read = (method: string, params: Record<string, unknown>): Promise<unknown> =>
    withTimeout(
      sendGuestCdpCommand(webContents, method, params),
      Math.max(0, deadline - Date.now()),
      'Screenshot timed out — the browser page did not respond.'
    )
  const metrics = await read('Page.getLayoutMetrics', {})
  // CDP, not executeJavaScript: Electron holds that until the page stops loading.
  const evaluated = await read('Runtime.evaluate', {
    expression: 'window.devicePixelRatio',
    returnByValue: true
  }).catch(() => null)
  const ratio = isRecord(evaluated) && isRecord(evaluated.result) ? evaluated.result.value : null
  const hostDip = readHostWindowDipSize(webContents)
  return readCaptureViewport(metrics, typeof ratio === 'number' ? ratio : null, hostDip)
}

export type OversizedViewportCapture = (
  webContents: WebContents,
  viewport: CaptureViewport,
  format: 'png' | 'jpeg',
  quality: number | undefined,
  holdPaint: CapturePaintHold
) => Promise<{ data: string }>

// Prefer CDP for beyond-viewport capture; bound stalls below agent-browser’s 30-second timeout.
export async function captureScreenshot(
  webContents: WebContents,
  params: Record<string, unknown> | undefined,
  holdPaint: CapturePaintHold,
  captureOversizedViewport?: OversizedViewportCapture
): Promise<{ data: string }> {
  if (webContents.isDestroyed()) {
    throw new Error('WebContents destroyed')
  }
  if (!webContents.debugger.isAttached()) {
    throw new Error('Debugger not attached')
  }

  const screenshotParams: Record<string, unknown> = {}
  for (const key of ['format', 'quality', 'clip'] as const) {
    if (params?.[key]) {
      screenshotParams[key] = params[key]
    }
  }
  for (const key of ['captureBeyondViewport', 'fromSurface'] as const) {
    if (params?.[key] != null) {
      screenshotParams[key] = params[key]
    }
  }

  const release = holdPaint()
  try {
    if (!screenshotParams.clip && !screenshotParams.captureBeyondViewport) {
      // A page too busy to report its layout is captured as asked, not held up for the full budget.
      const viewport = await measureCaptureViewport(webContents, OPTIONAL_MEASURE_TIMEOUT_MS).catch(
        () => null
      )
      const fmt = screenshotParams.format
      const tiledFormat =
        fmt === undefined || fmt === 'png' ? 'png' : fmt === 'jpeg' ? 'jpeg' : null
      if (
        tiledFormat &&
        screenshotParams.fromSurface !== false &&
        viewport?.viewportExceedsSurface &&
        captureOversizedViewport
      ) {
        // Tile an oversized viewport at native density so pixels stay sharp without GPU wrap-around.
        const quality = normalizeQuality(screenshotParams.quality)
        const tiled = await captureOversizedViewport(
          webContents,
          viewport,
          tiledFormat,
          quality,
          holdPaint
        )
        return { data: tiled.data }
      }
      if (viewport?.emulatedDensity) {
        // Chromium copies an emulated ratio's full pixel count from the smaller drawn surface and tiles it.
        screenshotParams.clip = { ...viewport.viewport, scale: viewport.scale }
      }
    }
    const frame = await captureUntilDrawn(webContents, screenshotParams, holdPaint)
    if (frame) {
      return frame
    }
    const fallback = await readRemoteCliAdmittedPage(webContents.id, () =>
      withTimeout(
        holdPaintUntilSettled(holdPaint, () =>
          captureOffscreenPage(webContents, () => webContents.capturePage())
        ),
        FALLBACK_CAPTURE_TIMEOUT_MS,
        SCREENSHOT_TIMEOUT_MESSAGE
      )
        .then((image) => encodeNativeImageScreenshot(image, params))
        .catch(() => null)
    )
    if (fallback) {
      return fallback
    }
    throw new Error(SCREENSHOT_TIMEOUT_MESSAGE)
  } finally {
    release()
  }
}
