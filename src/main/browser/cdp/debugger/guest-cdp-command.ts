import type { WebContents } from 'electron'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { BrowserError } from '../../browser-error'
import {
  captureOffscreenPage,
  changeOffscreenPageViewport
} from '../../backends/offscreen-page-viewport-capture-gate'
import { withAgentInputInjection } from '../input/agent-input-injection'
import {
  captureExternalDriveProvenance,
  noteExternalPageDelivery,
  type ExternalDriveProvenance
} from '../../guest-lifecycle/prompts/browser-external-app-guest-state'
import { cdpCommandActsOnPage } from './guest-cdp-acting-commands'
import { sendOffscreenPagePointerInput } from '../input/offscreen-frame-pointer-route'
import {
  readRemoteCliAdmittedPage,
  trackRemoteCliInput
} from '../../routing/input-ownership/remote-cli-page-admission'

// Resizing a crashed guest dereferences its missing Chromium view and can segfault main.
const VIEW_RESIZING_CDP_METHODS: ReadonlySet<string> = new Set([
  'Emulation.setDeviceMetricsOverride',
  'Emulation.setVisibleSize'
])

// Every command that changes the page's viewport, clears included, must not overlap a capture.
const VIEWPORT_CHANGING_CDP_METHODS: ReadonlySet<string> = new Set([
  ...VIEW_RESIZING_CDP_METHODS,
  'Emulation.clearDeviceMetricsOverride'
])

// Tracks every viewport/device-metrics mutation on a guest so screencast caches invalidate across writers.
const guestDeviceMetricsEpoch = new WeakMap<WebContents, number>()

export function readGuestDeviceMetricsEpoch(guest: WebContents): number {
  return guestDeviceMetricsEpoch.get(guest) ?? 0
}

export function bumpGuestDeviceMetricsEpoch(guest: WebContents): number {
  const next = readGuestDeviceMetricsEpoch(guest) + 1
  guestDeviceMetricsEpoch.set(guest, next)
  return next
}

export type GuestCdpCommandOptions = {
  /** Sent by a client of the page's CDP proxy socket, whatever RPC call is running around it. */
  cdpProxy?: boolean
  /** A script run that changes the page, though it carries no user gesture. */
  mutates?: boolean
}

/** Gate viewport and passthrough CDP commands against crashed guests. */
export function sendGuestCdpCommand(
  guest: WebContents,
  method: string,
  params?: Record<string, unknown>,
  sessionId?: string,
  options: GuestCdpCommandOptions = {}
): Promise<unknown> {
  // Read on entry: the waits below may resume outside the call that sent it.
  const provenance = options.cdpProxy ? 'cdp-proxy' : captureExternalDriveProvenance()
  const send = (): Promise<unknown> => {
    // Check and send in one task: isCrashed flips in the task that removes the view.
    if (VIEW_RESIZING_CDP_METHODS.has(method) && (guest.isDestroyed() || guest.isCrashed())) {
      return Promise.reject(
        new BrowserError(
          'browser_cdp_error',
          'The page crashed; its viewport can be changed again once it reloads.'
        )
      )
    }
    const sendRaw = (
      rawMethod: string,
      rawParams?: Record<string, unknown>,
      rawSessionId?: string
    ): Promise<unknown> => {
      // An act is marked as it is sent, past every wait, since desktop input during one clears
      // the mark. It marks for the provenance read on entry: a paired device's RPC caller or a
      // proxy client. The desktop's own and local RPC callers mark nothing here.
      if (
        cdpCommandActsOnPage(rawMethod, rawParams, rawMethod === method && options.mutates === true)
      ) {
        noteExternalPageDelivery(guest, provenance)
      }
      return Promise.resolve(
        rawSessionId === undefined
          ? guest.debugger.sendCommand(rawMethod, rawParams)
          : guest.debugger.sendCommand(rawMethod, rawParams, rawSessionId)
      )
    }
    return trackRemoteCliInput(guest.id, method, params, () =>
      method === 'Input.dispatchMouseEvent' &&
      sessionId === undefined &&
      params &&
      guest.isOffscreen()
        ? sendOffscreenPagePointerInput(guest, sendRaw, params)
        : sendRaw(method, params, sessionId)
    )
  }
  // Input already sent remains valid after revocation; its response carries no page data.
  if (method.startsWith('Input.')) {
    // Why: every Input sent here is an agent's or a remote viewer's, never this desktop user's, so
    // the guest's own handlers must not read it as a reason to move splits, history or shortcuts.
    return withAgentInputInjection(guest, send, {
      keyboard: method === 'Input.dispatchKeyEvent'
    })
  }
  if (VIEWPORT_CHANGING_CDP_METHODS.has(method)) {
    bumpGuestDeviceMetricsEpoch(guest)
    return readRemoteCliAdmittedPage(guest.id, () => changeOffscreenPageViewport(guest, send))
  }
  if (method === 'Page.captureScreenshot') {
    return readRemoteCliAdmittedPage(guest.id, () => captureOffscreenPage(guest, send))
  }
  return readRemoteCliAdmittedPage(guest.id, send)
}

const VISIBLE_SIZE_BEST_EFFORT_TIMEOUT_MS = 5_000
// Reserve headroom for offscreen-page-viewport-capture-gate's 500ms post-resize two-frame wait.
const VISIBLE_SIZE_FRAME_HEADROOM_MS = 600

/** Pipelines `Emulation.setDeviceMetricsOverride` and best-effort `Emulation.setVisibleSize` inside one offscreen viewport gate. */
export function sendGuestViewportMetricsCommands(
  guest: WebContents,
  metricsParams: Record<string, unknown>,
  visibleSizeParams: Record<string, unknown>,
  deadlineAt: number | undefined,
  /** Who asked for the viewport, passed explicitly: a stream's later changes run outside that call. */
  provenance: ExternalDriveProvenance
): Promise<void> {
  bumpGuestDeviceMetricsEpoch(guest)
  return readRemoteCliAdmittedPage(guest.id, () =>
    changeOffscreenPageViewport(guest, async () => {
      // Check and send in one task: isCrashed flips in the task that removes the view.
      if (guest.isDestroyed() || guest.isCrashed()) {
        throw new BrowserError(
          'browser_cdp_error',
          'The page crashed; its viewport can be changed again once it reloads.'
        )
      }
      const remainingMs =
        deadlineAt === undefined ? VISIBLE_SIZE_BEST_EFFORT_TIMEOUT_MS : deadlineAt - Date.now()
      if (deadlineAt !== undefined && remainingMs <= 0) {
        throw new Error('Timed out while running Emulation.setDeviceMetricsOverride.')
      }
      // Marked as the batch is sent, past the capture gate's wait.
      noteExternalPageDelivery(guest, provenance)
      // Pipeline both Emulation commands on the same CDP session (Chromium executes them in arrival order).
      const setMetrics = Promise.resolve(
        guest.debugger.sendCommand('Emulation.setDeviceMetricsOverride', metricsParams)
      )
      const visibleSizeTimeoutMs =
        deadlineAt === undefined
          ? VISIBLE_SIZE_BEST_EFFORT_TIMEOUT_MS
          : Math.min(
              VISIBLE_SIZE_BEST_EFFORT_TIMEOUT_MS,
              remainingMs,
              Math.max(
                50,
                Math.min(remainingMs - VISIBLE_SIZE_FRAME_HEADROOM_MS, Math.floor(remainingMs / 2))
              )
            )
      const setVisibleSize = withTimeout(
        Promise.resolve(guest.debugger.sendCommand('Emulation.setVisibleSize', visibleSizeParams)),
        visibleSizeTimeoutMs,
        undefined
      )
      const [metricsResult] = await Promise.allSettled([setMetrics, setVisibleSize])
      if (metricsResult.status === 'rejected') {
        throw metricsResult.reason
      }
    })
  )
}
