import type { WebContents } from 'electron'
import {
  crossSiteFrameTargets,
  frameSessionFor,
  isCrossSiteFrameTarget,
  type CrossSiteFrameTargets,
  type GuestSessionCdpSender,
  type ProbeWait
} from './guest-frame-input-sessions'
import type { PointerRoute } from './cross-site-frame-wheel-flush'
import { toFrame, type Point } from './cross-site-frame-geometry'
import { crossSiteFrameAt, pageHostsCrossSiteFrame } from './cross-site-frame-hit-test'
import { hasFrameCrashed } from './cross-site-frame-session-end'

// Finds the cross-site frames, outermost first, that pointer input at a point belongs to.

export const PAGE_ROUTE: PointerRoute = { frameIds: [], sessions: [], frames: [], pageScale: 1 }
// Same bound as focused-frame key routing; deeper frames fall back to their parent.
const MAX_FRAME_DEPTH = 6

function hasNoCrossSiteChildFrames(webContents: WebContents): boolean {
  const mainFrame = webContents.mainFrame
  const subtree = mainFrame?.framesInSubtree
  if (!Array.isArray(subtree)) {
    return false
  }
  // A crashed frame stays listed, and reading its process or origin throws.
  const frames = subtree.filter((frame) => !frame.isDestroyed())
  if (frames.length <= 1) {
    return true
  }
  const mainProcessId = mainFrame.processId
  if (
    typeof mainProcessId === 'number' &&
    mainProcessId > 0 &&
    frames.every((frame) => frame.processId === mainProcessId)
  ) {
    return true
  }
  const mainOrigin = mainFrame.origin
  if (!mainOrigin || mainOrigin === 'null') {
    return false
  }
  return frames.every((frame) => frame.origin === mainOrigin)
}

export function cutRoute(route: PointerRoute, depth: number): PointerRoute {
  return {
    ...route,
    frameIds: route.frameIds.slice(0, depth),
    sessions: route.sessions.slice(0, depth),
    frames: route.frames.slice(0, depth)
  }
}

/** A route found by an earlier event, cut at a frame that crashed since. */
export async function cutCrashedFrames(
  send: GuestSessionCdpSender,
  route: PointerRoute
): Promise<PointerRoute> {
  for (const [depth, sessionId] of route.sessions.entries()) {
    if (await hasFrameCrashed(send, sessionId)) {
      return cutRoute(route, depth)
    }
  }
  return route
}

export async function resolvePointerRoute(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  point: Point,
  { pressing, wait }: { pressing: boolean; wait?: ProbeWait }
): Promise<PointerRoute> {
  // Synchronous main-process frame-tree check skips 3 renderer-blocking CDP hit-test calls when no cross-site iframes exist.
  if (hasNoCrossSiteChildFrames(webContents)) {
    return PAGE_ROUTE
  }
  let known: CrossSiteFrameTargets | null = null
  if (!pressing) {
    // Moves and wheels skip the hit test on a page that hosted no cross-site frame a second ago; a
    // press hit-tests anyway, so a frame that loaded since then still gets the click.
    known = await crossSiteFrameTargets(webContents, send, { refresh: false })
    if (known.size === 0 || !(await pageHostsCrossSiteFrame(send, known))) {
      return PAGE_ROUTE
    }
  }
  let route = PAGE_ROUTE
  for (let depth = 0; depth < MAX_FRAME_DEPTH; depth += 1) {
    const frame = await crossSiteFrameAt(
      webContents,
      send,
      route.sessions.at(-1),
      toFrame(route.frames, point),
      wait
    )
    if (!frame) {
      return route
    }
    // The gate's list still answers if this event's probes outlasted its cache lifetime.
    if (
      !known?.has(frame.frameId) &&
      !(await isCrossSiteFrameTarget(webContents, send, frame.frameId))
    ) {
      return route
    }
    const sessionId = await frameSessionFor(webContents, send, frame.frameId)
    if (!sessionId || (await hasFrameCrashed(send, sessionId))) {
      return route
    }
    route = {
      frameIds: [...route.frameIds, frame.frameId],
      sessions: [...route.sessions, sessionId],
      frames: [...route.frames, frame.mapping],
      pageScale: depth === 0 ? frame.pageScale : route.pageScale
    }
  }
  return route
}

export async function isCrossSiteFrameUnderPointer(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  point: Point
): Promise<boolean> {
  if (hasNoCrossSiteChildFrames(webContents)) {
    return false
  }
  const frame = await crossSiteFrameAt(webContents, send, undefined, point)
  return frame !== null && (await isCrossSiteFrameTarget(webContents, send, frame.frameId))
}
