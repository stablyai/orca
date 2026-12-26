import type { WebContents } from 'electron'
import { BrowserError } from '../../browser-error'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { hasActiveScreencastDebuggerLease } from '../debugger/electron-debugger-lease'
import type { FrameMapping, Point } from './cross-site-frame-geometry'
import {
  onForgetGuestFrameSessions,
  type GuestSessionCdpSender
} from './guest-frame-input-sessions'

// Exceeds Chromium's 1Hz background-tab frame throttle (~1000ms) while staying bounded on hung frames.
const WHEEL_FLUSH_TIMEOUT_MS = 2_000
// Reuse hit-test route across stationary 30–60 Hz wheel bursts, avoiding per-tick DOM layout probes.
const WHEEL_ROUTE_CACHE_TTL_MS = 250

/** Level i is the frame `frameIds[i]`, reached through `sessions[i]` and mapped by `frames[i]`, outermost first. */
export type PointerRoute = {
  frameIds: readonly string[]
  sessions: readonly string[]
  frames: readonly FrameMapping[]
  /** The page's own scale: a pinch zoom, or a page without a mobile viewport shrunk to fit a phone. */
  pageScale: number
}

type CachedWheelRoute = {
  x: number
  y: number
  route: PointerRoute
  epoch: number
  url: string
  at: number
}

const wheelRouteByGuest = new WeakMap<WebContents, CachedWheelRoute>()
const wheelRouteGenByGuest = new WeakMap<WebContents, number>()
const wheelViewportGenByGuest = new WeakMap<WebContents, number>()

function readWheelViewportGeneration(webContents: WebContents): number {
  return wheelViewportGenByGuest.get(webContents) ?? 0
}

export function guardWheelViewport(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  wheel: boolean
): GuestSessionCdpSender {
  if (!wheel) {
    return send
  }
  const generation = readWheelViewportGeneration(webContents)
  return async (method, params, sessionId) => {
    if (params.type === 'mouseWheel' && generation !== readWheelViewportGeneration(webContents)) {
      throw new BrowserError(
        'browser_cdp_error',
        'The browser viewport is changing; retry the wheel input.'
      )
    }
    return send(method, params, sessionId)
  }
}

function bumpWheelRouteGen(webContents: WebContents): void {
  wheelRouteGenByGuest.set(webContents, (wheelRouteGenByGuest.get(webContents) ?? 0) + 1)
}

onForgetGuestFrameSessions((webContents) => {
  invalidateWheelRouteCache(webContents, true)
})

function readGuestUrl(webContents: WebContents): string {
  try {
    return typeof webContents.getURL === 'function' ? webContents.getURL() : ''
  } catch {
    return ''
  }
}

export function invalidateWheelRouteCache(webContents: WebContents, viewportChanged = false): void {
  wheelRouteByGuest.delete(webContents)
  bumpWheelRouteGen(webContents)
  if (viewportChanged) {
    wheelViewportGenByGuest.set(webContents, readWheelViewportGeneration(webContents) + 1)
  }
}

export async function resolveCachedWheelRoute(
  webContents: WebContents,
  point: Point,
  readEpoch: () => number,
  resolve: () => Promise<PointerRoute>
): Promise<PointerRoute> {
  const now = performance.now()
  const epochBefore = readEpoch()
  const cached = wheelRouteByGuest.get(webContents)
  const urlBefore = readGuestUrl(webContents)
  if (
    cached &&
    cached.x === point.x &&
    cached.y === point.y &&
    cached.epoch === epochBefore &&
    now - cached.at < WHEEL_ROUTE_CACHE_TTL_MS &&
    cached.url === urlBefore
  ) {
    return cached.route
  }
  const genBefore = wheelRouteGenByGuest.get(webContents) ?? 0
  const route = await resolve()
  // Skip caching if an invalidation, detach, viewport change, or navigation happened mid-probe.
  if (
    (wheelRouteGenByGuest.get(webContents) ?? 0) === genBefore &&
    readEpoch() === epochBefore &&
    readGuestUrl(webContents) === urlBefore
  ) {
    wheelRouteByGuest.set(webContents, {
      x: point.x,
      y: point.y,
      route,
      epoch: epochBefore,
      url: urlBefore,
      at: now
    })
  }
  return route
}

function hasFiniteWheelDelta(params: Record<string, unknown>): boolean {
  return (
    (typeof params.deltaX === 'number' && Number.isFinite(params.deltaX) && params.deltaX !== 0) ||
    (typeof params.deltaY === 'number' && Number.isFinite(params.deltaY) && params.deltaY !== 0)
  )
}

/**
 * Flush Chromium's MouseWheelPhaseHandler after a cross-site frame wheel when no active screencast
 * keeps the debugger attached and frames compositing at stream rate.
 */
export async function flushCrossSiteFrameWheelIfNeeded(
  webContents: WebContents,
  sendInput: GuestSessionCdpSender,
  sessionId: string,
  params: Record<string, unknown>,
  at: Point
): Promise<void> {
  if (
    params.type !== 'mouseWheel' ||
    !Number.isFinite(at.x) ||
    !Number.isFinite(at.y) ||
    at.x < 0 ||
    at.y < 0 ||
    !hasFiniteWheelDelta(params) ||
    hasActiveScreencastDebuggerLease(webContents)
  ) {
    return
  }
  await withTimeout(
    Promise.resolve()
      .then(() =>
        sendInput(
          'Input.dispatchMouseEvent',
          {
            type: 'mouseMoved',
            ...at,
            ...(typeof params.buttons === 'number' ? { buttons: params.buttons } : {}),
            ...(typeof params.modifiers === 'number' ? { modifiers: params.modifiers } : {})
          },
          sessionId
        )
      )
      .catch(() => undefined),
    WHEEL_FLUSH_TIMEOUT_MS,
    undefined
  )
}
