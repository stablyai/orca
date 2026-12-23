import type { WebContents } from 'electron'
import {
  crossSiteFrameTargets,
  forgetFrameSession,
  frameSessionFor,
  isCrossSiteFrameTarget,
  onForgetGuestFrameSessions,
  sendFrameSessionInput,
  settle,
  type CrossSiteFrameTargets,
  type GuestSessionCdpSender
} from './guest-frame-input-sessions'
import {
  flushCrossSiteFrameWheelIfNeeded,
  invalidateWheelRouteCache,
  guardWheelViewport,
  resolveCachedWheelRoute,
  type PointerRoute
} from './cross-site-frame-wheel-flush'
import { assertExpectedPageUrlForStep } from './browser-expected-page-url'
import { cdpPointerButtonMask, normalizeCdpPointerButton } from './cdp-pointer-targets'
import { assertRemoteCliPageAccess } from '../../routing/input-ownership/remote-cli-page-admission'
import {
  frameOwnerMapping,
  toFrame,
  type FrameMapping,
  type Point
} from './cross-site-frame-geometry'
import { coverFrameSessionWithFileChooserInterception } from './file-chooser-frame-coverage'
import {
  assertFrameAnswered,
  assertFrameResponsive,
  crossSiteFrameAt,
  isRecord,
  pageHostsCrossSiteFrame
} from './cross-site-frame-hit-test'

// Why: Chromium can't hit-test out-of-process frames on offscreen pages, so page-level CDP mouse
// input over a cross-site frame lands in its parent. Send it to the frame's own session instead.

const PAGE_ROUTE: PointerRoute = { frameIds: [], sessions: [], frames: [] }
// Same bound as focused-frame key routing; deeper frames fall back to their parent.
const MAX_FRAME_DEPTH = 6
// A press keeps its frame until release, as Chromium's mouse capture does for a drag.
const pressedRouteByGuest = new WeakMap<WebContents, PointerRoute>()
const hoveredRouteByGuest = new WeakMap<WebContents, PointerRoute>()
// Off every frame, so a frame the pointer left clears its hover as Chromium's mouse leave does.
const OFF_FRAME_POINT = { x: -1, y: -1 }

onForgetGuestFrameSessions((webContents) => {
  hoveredRouteByGuest.delete(webContents)
})

/** The route's frames through current sessions, cut at the first frame that is gone. */
async function reattachRoute(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  route: PointerRoute
): Promise<PointerRoute> {
  // A fresh target list prunes sessions of frames that are gone, so none of them is reused here.
  await crossSiteFrameTargets(webContents, send, { refresh: true })
  const sessions: string[] = []
  for (const frameId of route.frameIds) {
    const sessionId = await frameSessionFor(webContents, send, frameId)
    if (!sessionId) {
      break
    }
    sessions.push(sessionId)
  }
  return {
    frameIds: route.frameIds.slice(0, sessions.length),
    sessions,
    frames: route.frames.slice(0, sessions.length)
  }
}

/** A captured drag stays in its frames, which may have scrolled or moved since the press. */
async function remapCapturedRoute(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  route: PointerRoute
): Promise<PointerRoute> {
  // A frame that hung since the press would hold the held events, and the page's queue, forever.
  for (const sessionId of route.sessions) {
    await assertFrameResponsive(webContents, send, sessionId)
  }
  const frames: FrameMapping[] = []
  for (const [level, frameId] of route.frameIds.entries()) {
    const parentSessionId = level === 0 ? undefined : route.sessions[level - 1]
    const owner = await settle(send('DOM.getFrameOwner', { frameId }, parentSessionId))
    assertFrameAnswered(owner.outcome, parentSessionId)
    const backendNodeId =
      owner.outcome === 'ok' && isRecord(owner.value) ? owner.value.backendNodeId : undefined
    const box =
      typeof backendNodeId === 'number'
        ? await frameOwnerMapping(send, parentSessionId, backendNodeId)
        : null
    assertFrameAnswered(box?.timedOut ? 'timeout' : 'ok', parentSessionId)
    frames.push(box?.mapping ?? route.frames[level])
  }
  return { ...route, frames }
}

function hasNoCrossSiteChildFrames(webContents: WebContents): boolean {
  const mainFrame = webContents.mainFrame
  const frames = mainFrame?.framesInSubtree
  if (!Array.isArray(frames)) {
    return false
  }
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

async function resolvePointerRoute(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  point: Point,
  { pressing }: { pressing: boolean }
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
      toFrame(route.frames, point)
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
    if (!sessionId) {
      return route
    }
    route = {
      frameIds: [...route.frameIds, frame.frameId],
      sessions: [...route.sessions, sessionId],
      frames: [...route.frames, frame.mapping]
    }
  }
  return route
}

function isButtonHeld(params: Record<string, unknown>): boolean {
  return typeof params.buttons === 'number' && params.buttons !== 0
}

/** A press while another button is still held joins that button's capture, as a chord does. */
function isChordPress(params: Record<string, unknown>): boolean {
  const own = cdpPointerButtonMask(normalizeCdpPointerButton(String(params.button)))
  return typeof params.buttons === 'number' && (params.buttons & ~own) !== 0
}

// Chromium's reply when a frame navigated away or the debugger reattached since the session opened.
function isSessionGone(error: unknown): boolean {
  return error instanceof Error && /session with given id not found/i.test(error.message)
}

/**
 * When the pointer changes frames: frames it left lose hover, and the new frame's ancestors hover
 * its element. `send` checks the expected URL synchronously, so a mismatch escapes `settle`.
 */
async function moveHover(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  route: PointerRoute,
  point: Point
): Promise<void> {
  const previous = hoveredRouteByGuest.get(webContents) ?? PAGE_ROUTE
  if (previous.sessions.at(-1) === route.sessions.at(-1)) {
    return
  }
  hoveredRouteByGuest.set(webContents, route)
  for (const left of previous.sessions.toReversed()) {
    // Its leave can run page handlers too; a frame whose picker can't be caught gets none.
    const covered =
      !route.sessions.includes(left) &&
      (await settle(coverFrameSessionWithFileChooserInterception(webContents, left))).outcome ===
        'ok'
    if (covered) {
      await settle(
        send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...OFF_FRAME_POINT }, left)
      )
    }
  }
  for (let level = 0; level < route.sessions.length; level += 1) {
    const at = toFrame(route.frames.slice(0, level), point)
    await settle(
      send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at }, route.sessions[level - 1])
    )
  }
}

async function sendToRoute(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  route: PointerRoute,
  params: Record<string, unknown>,
  point: Point
): Promise<unknown> {
  // Routing and each earlier event awaited the page, which may have left the URL this input was
  // meant for or lost its remote admission; the checks throw before the send, stopping the sequence.
  const sendInput: GuestSessionCdpSender = (method, inputParams, inputSessionId) => {
    assertRemoteCliPageAccess(webContents.id)
    assertExpectedPageUrlForStep()
    return send(method, inputParams, inputSessionId)
  }
  // Input activates the frame and its ancestors, and any of them can open a file picker that only
  // its own session can catch, so cover them before the first event reaches any of them.
  for (const frameSessionId of route.sessions) {
    await coverFrameSessionWithFileChooserInterception(webContents, frameSessionId)
  }
  // Visible tabs handle hover natively via page-level mouseMoved, so only offscreen tabs track it here.
  if (webContents.isOffscreen?.() !== false) {
    await moveHover(webContents, sendInput, route, point)
  }
  const sessionId = route.sessions.at(-1)
  if (!sessionId) {
    return await sendInput('Input.dispatchMouseEvent', params)
  }
  const at = point.x < 0 || point.y < 0 ? OFF_FRAME_POINT : toFrame(route.frames, point)
  const frameParams = {
    ...params,
    // Off the page (a leave, or cleanup's cancelling release) stays off the frame too.
    ...at
  }
  // Wheels do not take focus, so send them directly without enabling focus emulation on the frame.
  const result =
    params.type === 'mouseWheel'
      ? await sendInput('Input.dispatchMouseEvent', frameParams, sessionId)
      : await sendFrameSessionInput(
          webContents,
          sendInput,
          sessionId,
          'Input.dispatchMouseEvent',
          frameParams
        )
  await flushCrossSiteFrameWheelIfNeeded(webContents, sendInput, sessionId, params, at)
  return result
}

/** Page-level Input.dispatchMouseEvent routed into the cross-site frame under the pointer. */
export async function sendOffscreenPagePointerInput(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  params: Record<string, unknown>,
  options: { readDeviceMetricsEpoch?: () => number } = {}
): Promise<unknown> {
  const { type, x, y } = params
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y)
  ) {
    return await send('Input.dispatchMouseEvent', params)
  }
  const point = { x, y }
  const readEpoch = options.readDeviceMetricsEpoch ?? (() => 0)
  if (type !== 'mouseWheel') {
    invalidateWheelRouteCache(webContents)
  }
  const pressed = pressedRouteByGuest.get(webContents)
  const captured =
    pressed &&
    (type === 'mouseReleased' ||
      (type === 'mouseMoved' && isButtonHeld(params)) ||
      (type === 'mousePressed' && isChordPress(params)))
      ? pressed
      : null
  const currentSend = guardWheelViewport(webContents, send, type === 'mouseWheel')
  let route = captured
    ? await remapCapturedRoute(webContents, send, captured)
    : type === 'mouseWheel'
      ? await resolveCachedWheelRoute(webContents, point, readEpoch, () =>
          resolvePointerRoute(webContents, send, point, { pressing: false })
        )
      : await resolvePointerRoute(webContents, send, point, { pressing: type === 'mousePressed' })
  let result: unknown
  try {
    result = await sendToRoute(webContents, currentSend, route, params, point)
  } catch (error) {
    if (!isSessionGone(error)) {
      throw error
    }
    // Only the dead session is replaced, so a live one is never orphaned by a rejected event.
    const dead = route.sessions.at(-1)
    if (dead) {
      forgetFrameSession(webContents, dead)
    }
    hoveredRouteByGuest.delete(webContents)
    invalidateWheelRouteCache(webContents)
    // A captured drag reattaches to its own frames rather than whatever is under the pointer now.
    route = captured
      ? await remapCapturedRoute(
          webContents,
          send,
          await reattachRoute(webContents, send, captured)
        )
      : await resolvePointerRoute(webContents, send, point, { pressing: type === 'mousePressed' })
    result = await sendToRoute(webContents, currentSend, route, params, point)
  }
  // Only delivered input moves the capture: a refused release keeps it for cleanup's release.
  if (type === 'mouseReleased' && !isButtonHeld(params)) {
    pressedRouteByGuest.delete(webContents)
  } else if (type === 'mousePressed' || captured) {
    // Keeps the remapped or reattached frames, so later held events don't repeat the recovery.
    pressedRouteByGuest.set(webContents, route)
  }
  return result
}
