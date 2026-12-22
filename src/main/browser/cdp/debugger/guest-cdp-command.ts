import { AsyncLocalStorage } from 'node:async_hooks'
import {
  guestOwner,
  prepareGuestCdpInput,
  scaleGuestCdpInput,
  submitGuestCdpInputScale,
  type Owner,
  type Confirmation
} from './guest-cdp-input-scale'
import { isEmbedderSizedScreencastGuest } from '../screencast/browser-screencast-guest-view-limit'
import { runDebuggerCommandWithTimeout } from '../screencast/browser-screencast-debugger-command'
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
  assertRemoteCliPageAccess,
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
type MetricsWrites = { attempt: number; effective: number; pending: number; resume?: () => void }
const guestDeviceMetricsEpoch = new WeakMap<WebContents, MetricsWrites>()

export function readGuestDeviceMetricsEpoch(guest: WebContents): number {
  return guestDeviceMetricsEpoch.get(guest)?.attempt ?? 0
}

// Defer at most one restore without blocking the manager queue or inheriting a CDP caller's scope.
export function canRestoreGuestMetrics(
  guest: WebContents,
  epoch: number,
  resume: () => void
): boolean {
  const writes = guestDeviceMetricsEpoch.get(guest)
  if (!writes || writes.effective > epoch || !writes.pending) {
    return !writes || writes.effective <= epoch
  }
  writes.resume = AsyncLocalStorage.bind(resume)
  return false
}

export function bumpGuestDeviceMetricsEpoch(guest: WebContents): number {
  const writes = beginGuestMetricsWrite(guest)
  writes.effective = writes.attempt
  return writes.attempt
}

function beginGuestMetricsWrite(guest: WebContents): MetricsWrites {
  const writes = guestDeviceMetricsEpoch.get(guest) ?? { attempt: 0, effective: 0, pending: 0 }
  writes.attempt++
  guestDeviceMetricsEpoch.set(guest, writes)
  return writes
}

// The viewer still owns the size until Chromium confirms its final clear.
export function viewerOwnsViewport(guest: WebContents): boolean {
  const owner = guestOwner(guest)
  return (
    !!owner &&
    !owner.disposed &&
    !guest.isDestroyed() &&
    !guest.isCrashed() &&
    isEmbedderSizedScreencastGuest(guest)
  )
}

/** Gate viewport and passthrough CDP commands against crashed guests. */
export function sendGuestCdpCommand(
  guest: WebContents,
  method: string,
  params?: Record<string, unknown>,
  sessionId?: string
): Promise<unknown> {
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
    const sendRaw = async (
      rawMethod: string,
      rawParams?: Record<string, unknown>,
      rawSessionId?: string
    ): Promise<unknown> => {
      const intent = rawMethod === method && rawParams?.type === params?.type ? params : rawParams
      const ready = prepareGuestCdpInput(
        guest,
        rawMethod,
        rawParams?.type === 'mouseReleased' ? intent : rawParams,
        sessionId
      )
      const scaled = scaleGuestCdpInput(guest, rawMethod, rawParams, rawSessionId)
      const result = trackRemoteCliInput(guest.id, rawMethod, intent, () =>
        guest.debugger.sendCommand(rawMethod, scaled, rawSessionId)
      )
      if (
        rawMethod === 'Input.dispatchMouseEvent' &&
        intent === params &&
        params?.button !== 'none' &&
        scaled?.type === 'mouseReleased' &&
        ready?.button === 'none' &&
        !scaled.buttons
      ) {
        void sendRaw(
          rawMethod,
          { type: 'mouseMoved', x: -1, y: -1, button: 'none', buttons: 0 },
          rawSessionId
        ).catch(() => {})
      }
      return result
    }
    const inputParams = prepareGuestCdpInput(guest, method, params, sessionId)
    if (method === 'Input.dispatchMouseEvent' && sessionId === undefined && inputParams) {
      // Page-level CDP wheels miss cross-site frames when the top document cannot scroll or is clipped.
      if (guest.isOffscreen() || inputParams.type === 'mouseWheel') {
        return sendOffscreenPagePointerInput(guest, sendRaw, inputParams, {
          readDeviceMetricsEpoch: () => readGuestDeviceMetricsEpoch(guest)
        })
      }
      invalidateWheelRouteCache(guest)
    }
    return sendRaw(method, inputParams, sessionId)
  }
  // Input already sent remains valid after revocation; its response carries no page data.
  if (method.startsWith('Input.')) {
    // Why: every Input sent here is an agent's or a remote viewer's, never this desktop user's, so
    // the guest's own handlers must not read it as a reason to move splits, history or shortcuts.
    return withAgentInputInjection(guest, send, { keyboard: method === 'Input.dispatchKeyEvent' })
  }
  if (VIEWPORT_CHANGING_CDP_METHODS.has(method)) {
    return readRemoteCliAdmittedPage(guest.id, async () => {
      if (sessionId === undefined && viewerOwnsViewport(guest)) {
        throw new BrowserError(
          'browser_cdp_error',
          'A connected viewer controls the page viewport.'
        )
      }
      const writes = beginGuestMetricsWrite(guest)
      const { attempt } = writes
      writes.pending++
      try {
        const result = await changeOffscreenPageViewport(guest, () => {
          assertRemoteCliPageAccess(guest.id)
          return submitViewportCommand(guest, method, params, send, sessionId)
        })
        writes.effective = Math.max(writes.effective, attempt)
        return result
      } finally {
        if (--writes.pending === 0 && writes.resume) {
          const resume = writes.resume
          writes.resume = undefined
          resume()
        }
      }
    })
  }
  if (method === 'Page.captureScreenshot') {
    return readRemoteCliAdmittedPage(guest.id, () => captureOffscreenPage(guest, send))
  }
  return readRemoteCliAdmittedPage(guest.id, send)
}

/** Trusted viewport teardown retains its cleanup path even after caller admission ends. */
export function clearGuestViewportMetrics(
  guest: WebContents,
  deadlineAt?: number,
  isCurrent = (): boolean => true,
  owner?: Owner,
  sharedReset?: Confirmation,
  onFirstClear?: () => void
): Promise<void> {
  if (!owner) {
    bumpGuestDeviceMetricsEpoch(guest)
  }
  return changeOffscreenPageViewport(guest, async () => {
    if (!isCurrent()) {
      return
    }
    if (deadlineAt !== undefined && Date.now() >= deadlineAt) {
      throw new Error('Timed out while running Emulation.clearDeviceMetricsOverride.')
    }
    const firstClear = owner?.disposed && !owner.resetSubmitted
    const pending = submitViewportCommand(
      guest,
      'Emulation.clearDeviceMetricsOverride',
      {},
      () => guest.debugger.sendCommand('Emulation.clearDeviceMetricsOverride', {}),
      undefined,
      owner?.disposed && !firstClear ? undefined : owner,
      sharedReset
    )
    if (firstClear) {
      onFirstClear?.()
    }
    await (firstClear
      ? runDebuggerCommandWithTimeout('Emulation.clearDeviceMetricsOverride', () => pending)
      : pending)
  })
}

async function submitViewportCommand<T>(
  guest: WebContents,
  method: string,
  params: Record<string, unknown> | undefined,
  send: () => Promise<T>,
  sessionId?: string,
  owner?: Owner,
  sharedReset?: Confirmation
): Promise<T> {
  invalidateWheelRouteCache(guest, true)
  try {
    return sessionId === undefined &&
      (method === 'Emulation.setDeviceMetricsOverride' ||
        method === 'Emulation.clearDeviceMetricsOverride')
      ? await submitGuestCdpInputScale(
          guest,
          method === 'Emulation.clearDeviceMetricsOverride' || typeof params?.scale !== 'number'
            ? 1
            : params.scale,
          send,
          owner,
          method === 'Emulation.clearDeviceMetricsOverride',
          sharedReset
        )
      : await send()
  } finally {
    invalidateWheelRouteCache(guest, true)
  }
}

const VISIBLE_SIZE_BEST_EFFORT_TIMEOUT_MS = 5_000
// Reserve headroom for offscreen-page-viewport-capture-gate's 500ms post-resize two-frame wait.
const VISIBLE_SIZE_FRAME_HEADROOM_MS = 600

/** Pipelines `Emulation.setDeviceMetricsOverride` and best-effort `Emulation.setVisibleSize` inside one offscreen viewport gate. */
export function sendGuestViewportMetricsCommands(
  guest: WebContents,
  metricsParams: Record<string, unknown>,
  visibleSizeParams: Record<string, unknown>,
  deadlineAt?: number,
  owner?: Owner
): Promise<void> {
  if (owner?.disposed) {
    return Promise.reject(new Error('Browser stream ended.'))
  }
  bumpGuestDeviceMetricsEpoch(guest)
  return readRemoteCliAdmittedPage(guest.id, () =>
    changeOffscreenPageViewport(guest, async () => {
      if (owner?.disposed) {
        throw new Error('Browser stream ended.')
      }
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
      assertRemoteCliPageAccess(guest.id)
      // Pipeline both Emulation commands on the same CDP session (Chromium executes them in arrival order).
      const setMetrics = submitViewportCommand(
        guest,
        'Emulation.setDeviceMetricsOverride',
        metricsParams,
        () => guest.debugger.sendCommand('Emulation.setDeviceMetricsOverride', metricsParams),
        undefined,
        owner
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
        submitViewportCommand(guest, 'Emulation.setVisibleSize', visibleSizeParams, () =>
          guest.debugger.sendCommand('Emulation.setVisibleSize', visibleSizeParams)
        ),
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
