import type { WebContents } from 'electron'
import {
  crossSiteFrameTargets,
  forgetFrameSession,
  frameSessionFor,
  onForgetGuestFrameSessions,
  sendFrameSessionInput,
  settle,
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
import type { CdpPointerOwner } from './cdp-pointer-input'
import {
  capturedPointerRoute,
  planPointerRelease,
  isSessionGone,
  notePointerDelivery,
  cancelAgentPress,
  type PointerPress
} from './frame-pointer-capture'
import { cdpPointerButtonMask, normalizeCdpPointerButton } from './cdp-pointer-targets'
import { assertRemoteCliPageAccess } from '../../routing/input-ownership/remote-cli-page-admission'
import {
  frameOwnerMapping,
  toFrame,
  type FrameMapping,
  type Point
} from './cross-site-frame-geometry'
import { coverFrameSessionWithFileChooserInterception } from './file-chooser-frame-coverage'
import { assertFrameAnswered, assertFrameResponsive } from './cross-site-frame-hit-test'
import { PAGE_ROUTE, resolvePointerRoute } from './cross-site-frame-pointer-route'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

// Why: page-level CDP mouse input over a cross-site frame lands in its parent (on offscreen pages
// and on visible tabs too). Send it to the cross-site frame's own session instead.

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
    ...route,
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
      owner.outcome === 'ok' && isPlainRecord(owner.value) ? owner.value.backendNodeId : undefined
    const box =
      typeof backendNodeId === 'number'
        ? await frameOwnerMapping(send, parentSessionId, backendNodeId)
        : null
    assertFrameAnswered(box?.timedOut ? 'timeout' : 'ok', parentSessionId)
    frames.push(box?.mapping ?? route.frames[level])
  }
  return { ...route, frames }
}

function isButtonHeld(params: Record<string, unknown>): boolean {
  return typeof params.buttons === 'number' && params.buttons !== 0
}

/** A press while another button is still held joins that button's capture, as a chord does. */
function isChordPress(params: Record<string, unknown>): boolean {
  const own = cdpPointerButtonMask(normalizeCdpPointerButton(String(params.button)))
  return typeof params.buttons === 'number' && (params.buttons & ~own) !== 0
}

/** Chromium scales every session's points by the page's scale; only the page itself undoes it. */
function toFrameInput({ frames, pageScale }: PointerRoute, point: Point): Point {
  const at = toFrame(frames, point)
  return frames.length === 0 ? at : { x: at.x / pageScale, y: at.y / pageScale }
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
    const at = toFrameInput({ ...route, frames: route.frames.slice(0, level) }, point)
    await settle(
      send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at }, route.sessions[level - 1])
    )
  }
}

function guardedInput(
  webContents: WebContents,
  send: GuestSessionCdpSender
): GuestSessionCdpSender {
  // Routing and each earlier event awaited the page, which may have left the URL this input was
  // meant for or lost its remote admission; the checks throw before the send, stopping the sequence.
  return (method, inputParams, inputSessionId) => {
    assertRemoteCliPageAccess(webContents.id)
    assertExpectedPageUrlForStep()
    return send(method, inputParams, inputSessionId)
  }
}

async function sendToRoute(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  route: PointerRoute,
  params: Record<string, unknown>,
  point: Point
): Promise<unknown> {
  const sendInput = guardedInput(webContents, send)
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
  const at = point.x < 0 || point.y < 0 ? OFF_FRAME_POINT : toFrameInput(route, point)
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
  options: {
    readDeviceMetricsEpoch?: () => number
    owner?: CdpPointerOwner
    intentButton?: unknown
    releaseAgentPointer?: PointerPress
    delivery?: { press?: PointerPress }
  } = {}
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
  if (options.releaseAgentPointer && type === 'mouseReleased') {
    return cancelAgentPress(
      webContents,
      guardedInput(webContents, send),
      params,
      options.releaseAgentPointer
    )
  }
  const owner = options.owner ?? 'person'
  const release = planPointerRelease(webContents, owner, params, options.intentButton)
  const pressed =
    type === 'mouseReleased'
      ? release?.route
      : type === 'mouseWheel'
        ? undefined
        : capturedPointerRoute(webContents, owner, params)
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
  if (type === 'mousePressed' || type === 'mouseReleased' || captured) {
    notePointerDelivery(
      webContents,
      owner,
      params,
      route,
      options.intentButton,
      options.delivery?.press,
      captured,
      release
    )
  }
  return result
}
