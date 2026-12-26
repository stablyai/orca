import * as metrics from './guest-cdp-metrics'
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
import type { BrowserViewportOverride } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { BrowserError } from '../../browser-error'
import {
  captureOffscreenPage,
  changeOffscreenPageViewport
} from '../../backends/offscreen-page-viewport-capture-gate'
import { withAgentInputInjection } from '../input/agent-input-injection'
import { invalidateWheelRouteCache } from '../input/cross-site-frame-wheel-flush'
import {
  resetAfterRelease,
  planPointerRelease,
  notePointerDelivery,
  submittingPointer,
  type PointerPress
} from '../input/frame-pointer-capture'
import { sendOffscreenPagePointerInput } from '../input/offscreen-frame-pointer-route'
import { activeRpcBrowserPagePicker } from '../../agent-browser/session-routing/person-pick-hold'
import {
  assertRemoteCliPageAccess,
  isRemoteCliPageInput,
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

export const { bumpGuestDeviceMetricsEpoch, readGuestDeviceMetricsEpoch } = metrics

export function viewerOwnsViewport(guest: WebContents): boolean {
  const owner = guestOwner(guest)
  const live = owner && !owner.disposed && !guest.isDestroyed() && !guest.isCrashed()
  return !!live && isEmbedderSizedScreencastGuest(guest)
}

export function sendGuestViewportOverride(
  guest: WebContents,
  override: BrowserViewportOverride | null,
  onMetricsApplied?: (epoch: number) => void,
  restoreEpoch?: number
): Promise<unknown> {
  const { width, height, deviceScaleFactor, mobile } = override ?? {}
  const size = metrics.hasNewerVisibleSize(guest, restoreEpoch) ? { dontSetVisibleSize: true } : {}
  const method = override
    ? 'Emulation.setDeviceMetricsOverride'
    : 'Emulation.clearDeviceMetricsOverride'
  const params = override ? { width, height, deviceScaleFactor, mobile, ...size } : {}
  return sendGuestCdpCommand(guest, method, params, undefined, { onMetricsApplied })
}

/** Gate viewport and passthrough CDP commands against crashed guests. */
export function sendGuestCdpCommand(
  guest: WebContents,
  method: string,
  params?: Record<string, unknown>,
  sessionId?: string,
  options?: {
    onMetricsApplied?: (epoch: number) => void
    fromDebugger?: boolean
    releaseAgentPointer?: PointerPress
  }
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
    const delivery: { press?: PointerPress } = {}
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
      const result = trackRemoteCliInput(guest.id, rawMethod, intent, (release) => {
        if (rawMethod === 'Input.dispatchMouseEvent' && !options?.releaseAgentPointer) {
          delivery.press = submittingPointer(guest, release, rawSessionId) ?? delivery.press
        }
        return guest.debugger.sendCommand(rawMethod, scaled, rawSessionId)
      })
      if (
        rawMethod === 'Input.dispatchMouseEvent' &&
        intent === params &&
        params?.button !== 'none' &&
        scaled?.type === 'mouseReleased' &&
        ready?.button === 'none' &&
        !scaled.buttons
      ) {
        return resetAfterRelease(guest, result, sendRaw, rawSessionId, params?.modifiers)
      }
      // Revocation can reject the caller after Chromium has confirmed the debugger write.
      return options?.fromDebugger && rawSessionId === undefined
        ? metrics.trackDebuggerSetting(guest, rawMethod, result)
        : result
    }
    const inputParams = prepareGuestCdpInput(guest, method, params, sessionId)
    if (method === 'Input.dispatchMouseEvent' && inputParams) {
      // Page-level CDP mouse input misses cross-site frames on both offscreen and visible tabs (#48525, #67013, #81461).
      const owner =
        options?.releaseAgentPointer || isRemoteCliPageInput(guest.id)
          ? 'agent'
          : activeRpcBrowserPagePicker()
      if (sessionId !== undefined) {
        const release = planPointerRelease(guest, owner, inputParams, params?.button, sessionId)
        return sendRaw(method, inputParams, sessionId).then((result) => {
          notePointerDelivery(
            guest,
            owner,
            inputParams,
            sessionId,
            params?.button,
            delivery.press,
            null,
            release
          )
          return result
        })
      }
      return sendOffscreenPagePointerInput(guest, sendRaw, inputParams, {
        intentButton: params?.button,
        delivery,
        owner,
        releaseAgentPointer: options?.releaseAgentPointer,
        readDeviceMetricsEpoch: () => readGuestDeviceMetricsEpoch(guest)
      })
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
      const submit = () => {
        assertRemoteCliPageAccess(guest.id)
        if (sessionId === undefined && viewerOwnsViewport(guest)) {
          const message = 'A connected viewer controls the page viewport.'
          throw new BrowserError('browser_cdp_error', message)
        }
        return submitViewportCommand(guest, method, params, send, sessionId)
      }
      return sessionId === undefined
        ? metrics.writeGuestMetrics(guest, method, submit, options?.onMetricsApplied)
        : changeOffscreenPageViewport(guest, submit)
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
      const method = 'Emulation.setDeviceMetricsOverride'
      const send = () => guest.debugger.sendCommand(method, metricsParams)
      const setMetrics = submitViewportCommand(
        guest,
        method,
        metricsParams,
        () => metrics.writeGuestMetrics(guest, method, send()),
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
