import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { browserManager } from '../../browser/guest-lifecycle/manager/browser-manager'
import { captureOffscreenPage } from '../../browser/backends/offscreen-page-viewport-capture-gate'
import { tryInvalidateGuest } from '../../browser/cdp/debugger/guest-paint-hold'
import {
  isNativeCaptureBusy,
  occupyNativeCaptureLane
} from '../../window/visibility/native-capture-lane'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'
import {
  BROWSER_AGENT_PREVIEW_CAPTURE_CHANNEL,
  BROWSER_AGENT_PREVIEW_MAX_WIDTH,
  type BrowserAgentPreviewCaptureArgs,
  type BrowserAgentPreviewFrame
} from '#shared/browser/automation/browser-agent-preview-contract'

export const PREVIEW_CAPTURE_TIMEOUT_MS = 2_000
export const PREVIEW_ABANDONED_HOLD_CAP_MS = 15_000
const PREVIEW_JPEG_QUALITY = 72
const MIN_PREVIEW_WIDTH = 160

export type PreviewCaptureImage = {
  isEmpty: () => boolean
  getSize: () => { width: number; height: number }
  resize: (options: { width: number; quality: 'good' }) => PreviewCaptureImage
  toJPEG: (quality: number) => Buffer
}

export type PreviewCaptureGuest = {
  id: number
  isDestroyed: () => boolean
  getType?: () => string
  capturePage: () => Promise<PreviewCaptureImage>
}

export type BrowserAgentPreviewHandlerDeps<
  Sender extends { id: number } = Electron.WebContents,
  Guest extends PreviewCaptureGuest = Electron.WebContents
> = {
  isTrustedRenderer: (sender: Sender) => boolean
  isAgentUsingPage: (browserPageId: string) => boolean
  hasLoadError: (browserPageId: string) => boolean
  getAuthorizedGuest: (browserPageId: string, senderWebContentsId: number) => Guest | null
  holdPaintForCapture: (guestWebContentsId: number) => () => void
  isCaptureLaneBusy: (guest: Guest) => boolean
  occupyCaptureLane: (guest: Guest, capture: Promise<unknown>) => void
  invalidateGuest: (guest: Guest, wakeWebview: boolean) => void
  captureOffscreen: <T>(guest: Guest, run: () => Promise<T>) => Promise<T>
  captureTimeoutMs?: number
  abandonedHoldCapMs?: number
}

const defaultDeps: BrowserAgentPreviewHandlerDeps<Electron.WebContents, Electron.WebContents> = {
  isTrustedRenderer: isTrustedBrowserRenderer,
  isAgentUsingPage: (browserPageId) => browserManager.control.isAgentUsingPage(browserPageId),
  hasLoadError: (browserPageId) => browserManager.getBrowserPageLoadError(browserPageId) !== null,
  getAuthorizedGuest: (browserPageId, senderId) =>
    browserManager.getAuthorizedGuest(browserPageId, senderId),
  holdPaintForCapture: (guestId) => browserManager.paintHolds.holdPaintForCapture(guestId),
  isCaptureLaneBusy: (guest) => isNativeCaptureBusy(guest),
  occupyCaptureLane: (guest, capture) => occupyNativeCaptureLane(guest, capture),
  invalidateGuest: (guest, wakeWebview) => tryInvalidateGuest(guest, wakeWebview),
  captureOffscreen: (guest, run) => captureOffscreenPage(guest, run)
}

function readCaptureArgs(raw: unknown): BrowserAgentPreviewCaptureArgs | null {
  if (typeof raw !== 'object' || raw === null) {
    return null
  }
  const browserPageId = 'browserPageId' in raw ? raw.browserPageId : undefined
  const maxWidth = 'maxWidth' in raw ? raw.maxWidth : undefined
  if (typeof browserPageId !== 'string' || browserPageId.length === 0) {
    return null
  }
  const width =
    typeof maxWidth === 'number' && Number.isFinite(maxWidth) && maxWidth > 0
      ? maxWidth
      : BROWSER_AGENT_PREVIEW_MAX_WIDTH
  return {
    browserPageId,
    maxWidth: Math.round(
      Math.min(BROWSER_AGENT_PREVIEW_MAX_WIDTH, Math.max(MIN_PREVIEW_WIDTH, width))
    )
  }
}

function encodePreviewFrame(
  image: PreviewCaptureImage,
  maxWidth: number
): BrowserAgentPreviewFrame | null {
  if (image.isEmpty()) {
    return null
  }
  const original = image.getSize()
  if (original.width <= 0 || original.height <= 0) {
    return null
  }
  const scaled =
    original.width > maxWidth ? image.resize({ width: maxWidth, quality: 'good' }) : image
  const { width, height } = scaled.getSize()
  if (width <= 0 || height <= 0) {
    return null
  }
  const jpeg = scaled.toJPEG(PREVIEW_JPEG_QUALITY)
  if (jpeg.length === 0) {
    return null
  }
  return { dataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}`, width, height }
}

function withinTimeout<T>(pending: Promise<T>, timeoutMs: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs)
    pending.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(null)
      }
    )
  })
}

export function createBrowserAgentPreviewCaptureHandler<
  Sender extends { id: number } = Electron.WebContents,
  Guest extends PreviewCaptureGuest = Electron.WebContents
>(
  deps: BrowserAgentPreviewHandlerDeps<Sender, Guest>
): (event: { sender: Sender }, raw: unknown) => Promise<BrowserAgentPreviewFrame | null> {
  // One capture per guest at a time; a slow page skips frames instead of queueing them.
  const capturingGuestIds = new Set<number>()
  const captureTimeoutMs = deps.captureTimeoutMs ?? PREVIEW_CAPTURE_TIMEOUT_MS
  const abandonedHoldCapMs = deps.abandonedHoldCapMs ?? PREVIEW_ABANDONED_HOLD_CAP_MS

  return async (event, raw: unknown): Promise<BrowserAgentPreviewFrame | null> => {
    if (!deps.isTrustedRenderer(event.sender)) {
      return null
    }
    const args = readCaptureArgs(raw)
    if (!args || !deps.isAgentUsingPage(args.browserPageId)) {
      return null
    }
    const guest = deps.getAuthorizedGuest(args.browserPageId, event.sender.id)
    if (
      !guest ||
      guest.isDestroyed() ||
      capturingGuestIds.has(guest.id) ||
      deps.isCaptureLaneBusy(guest)
    ) {
      return null
    }
    const isWebview = guest.getType?.() === 'webview'
    // The load error overlay hides webviews; Chromium never completes those captures.
    if (isWebview && deps.hasLoadError(args.browserPageId)) {
      return null
    }
    const guestId = guest.id
    capturingGuestIds.add(guestId)
    let releasePaint: () => void
    try {
      releasePaint = deps.holdPaintForCapture(guestId)
    } catch {
      capturingGuestIds.delete(guestId)
      return null
    }
    let released = false
    let holdCapTimer: ReturnType<typeof setTimeout> | null = null
    const cleanup = (): void => {
      if (released) {
        return
      }
      released = true
      if (holdCapTimer !== null) {
        clearTimeout(holdCapTimer)
        holdCapTimer = null
      }
      capturingGuestIds.delete(guestId)
      releasePaint()
    }
    let capture: Promise<PreviewCaptureImage | null>
    try {
      deps.invalidateGuest(guest, isWebview)
      capture = deps
        .captureOffscreen(guest, () =>
          guest.isDestroyed() ? Promise.resolve(null) : guest.capturePage()
        )
        .catch(() => null)
      deps.occupyCaptureLane(guest, capture)
    } catch {
      cleanup()
      return null
    }
    // Keep the hold until capture settles, capped so a hung Electron readback cannot leak forever.
    let settled = false
    void capture.finally(() => {
      settled = true
      cleanup()
    })
    const image = await withinTimeout(capture, captureTimeoutMs)
    if (!settled) {
      holdCapTimer = setTimeout(cleanup, abandonedHoldCapMs)
    }
    if (!image || guest.isDestroyed()) {
      return null
    }
    try {
      return encodePreviewFrame(image, args.maxWidth)
    } catch {
      return null
    }
  }
}

/** Stills only for pages an agent drives now, and only for the renderer that hosts them. */
export function registerBrowserAgentPreviewHandlers(
  registrar: IpcHandleRegistrar,
  deps: BrowserAgentPreviewHandlerDeps<Electron.WebContents, Electron.WebContents> = defaultDeps
): void {
  registrar.handle(
    BROWSER_AGENT_PREVIEW_CAPTURE_CHANNEL,
    createBrowserAgentPreviewCaptureHandler(deps)
  )
}
