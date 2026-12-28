import { captureOffscreenPage } from '../../backends/offscreen-page-viewport-capture-gate'
import {
  holdPaintUntilCdpCaptureSettles,
  holdPaintUntilSettled,
  tryInvalidateGuest,
  type CapturePaintHold
} from '../debugger/guest-paint-hold'
import type { WebContents } from 'electron'
import { sendGuestCdpCommand } from '../debugger/guest-cdp-command'
import {
  assertRemoteCliPageAccess,
  readRemoteCliAdmittedPage
} from '../../routing/input-ownership/remote-cli-page-admission'
import type { CaptureViewport } from './cdp-capture-scale'
import { measureCaptureViewport } from './cdp-capture-viewport-measurement'
import {
  CaptureLostToNavigationError,
  rejectWhenPageNavigates,
  runOnceLoadingStops
} from './capture-lost-to-navigation'
import { runSerializedClippedCapture } from './cdp-clipped-capture-queue'
import { withTimeout } from './cdp-command-timeout'
import { encodeNativeImageScreenshot, normalizeQuality } from './cdp-screenshot-fallback-image'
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

// Undrawn pages can leave captures pending; cheap probes trigger a frame for the original request.
export function captureUntilDrawn(
  webContents: WebContents,
  params: Record<string, unknown>,
  holdPaint: CapturePaintHold,
  timeoutMs = SCREENSHOT_TIMEOUT_MS,
  onClipOutdated?: () => void
): Promise<{ data: string } | null> {
  return new Promise((resolve, reject) => {
    let settled = false
    let stopWaitingForLoad: (() => void) | undefined
    const finish = (settle: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(deadline)
      clearProbes()
      stopWaitingForLoad?.()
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
        rejectWhenPageNavigates(
          webContents,
          sendGuestCdpCommand(webContents, 'Page.captureScreenshot', requestParams)
        )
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
    const clipped = Boolean(params.clip || params.captureBeyondViewport)
    let lostToNavigation = false
    const onCaptureError = (error: unknown): void => {
      if (error instanceof CaptureLostToNavigationError) {
        lostToNavigation = true
        clearProbes()
        continueOnNewPage()
        return
      }
      finish(() => reject(error instanceof Error ? error : new Error(String(error))))
    }
    const continueOnNewPage = (): void => {
      if (settled || !checkAccess()) {
        return
      }
      if (webContents.isLoadingMainFrame()) {
        stopWaitingForLoad = runOnceLoadingStops(webContents, continueOnNewPage)
      } else if (clipped) {
        // The clip was measured on the page that is gone.
        onClipOutdated?.()
        finish(() => resolve(null))
      } else {
        captureViewport()
      }
    }
    const webview = !webContents.isDestroyed() && webContents.getType() === 'webview'
    const captureViewport = (): void => {
      probes = FRAME_PROBE_OFFSETS_MS.map((offsetMs) =>
        setTimeout(() => {
          send(FRAME_PROBE_PARAMS)?.catch(() => {})
          // The plain invalidate() in send() doesn't make a webview draw.
          tryInvalidateGuest(webContents, webview)
        }, offsetMs)
      )
      send(params)?.then(onCaptureResult, onCaptureError)
    }
    if (clipped) {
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
        isSettled: () => settled || lostToNavigation,
        sendProbe: () => {
          const probe = send({ ...params, format: 'jpeg', quality: 1 })
          probe?.catch(
            (error) => error instanceof CaptureLostToNavigationError && onCaptureError(error)
          )
          return probe
        },
        sendCapture: () => send(params),
        onProbeStarted: repaint,
        onCaptureStarted: webview ? repaint : clearProbes,
        onResult: onCaptureResult,
        onError: onCaptureError
      })
    } else {
      captureViewport()
    }
  })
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

  const deadline = Date.now() + SCREENSHOT_TIMEOUT_MS
  let measuredClip = false
  let clipOutdated = false
  const onClipOutdated = (): void => {
    clipOutdated = measuredClip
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
        measuredClip = true
      }
    }
    let frame = await captureUntilDrawn(
      webContents,
      screenshotParams,
      holdPaint,
      SCREENSHOT_TIMEOUT_MS,
      onClipOutdated
    )
    while (clipOutdated && Date.now() < deadline) {
      clipOutdated = false
      const viewport = await measureCaptureViewport(
        webContents,
        Math.min(deadline - Date.now(), OPTIONAL_MEASURE_TIMEOUT_MS)
      ).catch(() => null)
      if (viewport?.emulatedDensity) {
        screenshotParams.clip = { ...viewport.viewport, scale: viewport.scale }
      } else {
        delete screenshotParams.clip
      }
      const timeLeft = Math.max(deadline - Date.now(), 1)
      frame = await captureUntilDrawn(
        webContents,
        screenshotParams,
        holdPaint,
        timeLeft,
        onClipOutdated
      )
    }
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
