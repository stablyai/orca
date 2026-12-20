import { assertExpectedPageUrlForStep } from '../input/browser-expected-page-url'
import {
  afterGuestCdpViewportWrites,
  runGuestCdpViewportOperation,
  scaleGuestCdpInput,
  setGuestCdpInputScale,
  clearGuestCdpInputScale
} from './guest-cdp-input-scale'
import type { WebContents } from 'electron'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { BrowserError } from '../../browser-error'
import {
  captureOffscreenPage,
  changeOffscreenPageViewport
} from '../../backends/offscreen-page-viewport-capture-gate'
import { withAgentInputInjection } from '../input/agent-input-injection'
import { invalidateWheelRouteCache } from '../input/cross-site-frame-wheel-flush'
import { sendOffscreenPagePointerInput } from '../input/offscreen-frame-pointer-route'
import {
  readRemoteCliAdmittedPage,
  assertRemoteCliPageAccess,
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

/** Gate viewport and passthrough CDP commands against crashed guests. */
export function sendGuestCdpCommand(
  guest: WebContents,
  method: string,
  params?: Record<string, unknown>,
  sessionId?: string
): Promise<unknown> {
  const spatial =
    method.startsWith('Input.') &&
    params &&
    ('x' in params || 'y' in params || Array.isArray(params.touchPoints))
  const inputDeadlineAt = Date.now() + 8_000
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
      const deliver = async (): Promise<unknown> => {
        if (spatial) {
          if (Date.now() >= inputDeadlineAt) {
            throw new Error('Timed out waiting for the browser viewport before input.')
          }
          assertRemoteCliPageAccess(guest.id)
          assertExpectedPageUrlForStep()
        }
        const scaled = scaleGuestCdpInput(guest, rawMethod, rawParams, rawSessionId)
        return rawSessionId === undefined
          ? guest.debugger.sendCommand(rawMethod, scaled)
          : guest.debugger.sendCommand(rawMethod, scaled, rawSessionId)
      }
      return deliver()
    }
    return trackRemoteCliInput(guest.id, method, params, () => {
      if (method === 'Input.dispatchMouseEvent' && sessionId === undefined && params) {
        // Page-level CDP wheels miss cross-site frames when the top document cannot scroll or is clipped.
        if (guest.isOffscreen() || params.type === 'mouseWheel') {
          return sendOffscreenPagePointerInput(guest, sendRaw, params, {
            readDeviceMetricsEpoch: () => readGuestDeviceMetricsEpoch(guest)
          })
        }
        invalidateWheelRouteCache(guest)
      }
      return sendRaw(method, params, sessionId)
    })
  }
  // Input already sent remains valid after revocation; its response carries no page data.
  if (method.startsWith('Input.')) {
    // Why: every Input sent here is an agent's or a remote viewer's, never this desktop user's, so
    // the guest's own handlers must not read it as a reason to move splits, history or shortcuts.
    const inject = (): Promise<unknown> =>
      withAgentInputInjection(guest, send, { keyboard: method === 'Input.dispatchKeyEvent' })
    return spatial ? afterGuestCdpViewportWrites(guest, inject, inputDeadlineAt) : inject()
  }
  if (VIEWPORT_CHANGING_CDP_METHODS.has(method)) {
    bumpGuestDeviceMetricsEpoch(guest)
    return runGuestCdpViewportOperation(guest, () =>
      readRemoteCliAdmittedPage(guest.id, () =>
        changeOffscreenPageViewport(guest, async () => {
          const result = await send()
          if (sessionId === undefined) {
            if (method === 'Emulation.clearDeviceMetricsOverride') {
              clearGuestCdpInputScale(guest)
            } else if (method === 'Emulation.setDeviceMetricsOverride') {
              setGuestCdpInputScale(guest, typeof params?.scale === 'number' ? params.scale : 1)
            }
          }
          return result
        })
      )
    )
  }
  if (method === 'Page.captureScreenshot') {
    return readRemoteCliAdmittedPage(guest.id, () => captureOffscreenPage(guest, send))
  }
  return readRemoteCliAdmittedPage(guest.id, send)
}

/** Trusted viewport teardown retains its cleanup path even after caller admission ends. */
export function clearGuestViewportMetrics(guest: WebContents, deadlineAt?: number): Promise<void> {
  return runGuestCdpViewportOperation(guest, () =>
    changeOffscreenPageViewport(guest, async () => {
      if (deadlineAt !== undefined && Date.now() >= deadlineAt) {
        throw new Error('Timed out while running Emulation.clearDeviceMetricsOverride.')
      }
      await guest.debugger.sendCommand('Emulation.clearDeviceMetricsOverride', {})
      clearGuestCdpInputScale(guest)
    })
  )
}

const VISIBLE_SIZE_BEST_EFFORT_TIMEOUT_MS = 5_000
// Reserve headroom for offscreen-page-viewport-capture-gate's 500ms post-resize two-frame wait.
const VISIBLE_SIZE_FRAME_HEADROOM_MS = 600

export function sendGuestViewportMetricsCommands(
  guest: WebContents,
  metricsParams: Record<string, unknown>,
  visibleSizeParams: Record<string, unknown>,
  deadlineAt?: number
): Promise<void> {
  bumpGuestDeviceMetricsEpoch(guest)
  return runGuestCdpViewportOperation(guest, () =>
    writeGuestViewportMetricsCommands(guest, metricsParams, visibleSizeParams, deadlineAt)
  )
}

/** Pipelines `Emulation.setDeviceMetricsOverride` and best-effort `Emulation.setVisibleSize` inside one offscreen viewport gate. */
function writeGuestViewportMetricsCommands(
  guest: WebContents,
  metricsParams: Record<string, unknown>,
  visibleSizeParams: Record<string, unknown>,
  deadlineAt?: number
): Promise<void> {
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
      // Pipeline both Emulation commands on the same CDP session (Chromium executes them in arrival order).
      const setMetrics = Promise.resolve(
        guest.debugger.sendCommand('Emulation.setDeviceMetricsOverride', metricsParams)
      ).then((result) => {
        setGuestCdpInputScale(
          guest,
          typeof metricsParams.scale === 'number' ? metricsParams.scale : 1
        )
        return result
      })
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
