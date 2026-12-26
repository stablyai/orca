import type { WebContents } from 'electron'
import {
  emulateFrameFocus,
  forgetFrameSession,
  onForgetGuestFrameSessions,
  settle,
  type GuestSessionCdpSender,
  type ProbeWait
} from './guest-frame-input-sessions'
import {
  flushCrossSiteFrameWheelIfNeeded,
  invalidateWheelRouteCache,
  guardWheelViewport,
  resolveCachedWheelRoute,
  type PointerRoute
} from './cross-site-frame-wheel-flush'
import { endWithFrameSession, isFrameSessionGone } from './cross-site-frame-session-end'
import { assertExpectedPageUrlForStep } from './browser-expected-page-url'
import { cdpPointerButtonMask, normalizeCdpPointerButton } from './cdp-pointer-targets'
import { assertRemoteCliPageAccess } from '../../routing/input-ownership/remote-cli-page-admission'
import { toFrame, type Point } from './cross-site-frame-geometry'
import { coverFrameSessionWithFileChooserInterception } from './file-chooser-frame-coverage'
import {
  isFrameRemoved,
  needsReattach,
  reattachRoute,
  remapCapturedRoute
} from './cross-site-frame-held-route'
import { isFrameUnresponsive } from './cross-site-frame-hit-test'
import { cutCrashedFrames, PAGE_ROUTE, resolvePointerRoute } from './cross-site-frame-pointer-route'
import { forgetFrameDrag, sendFrameDragInput } from './cross-site-frame-html-drag'
import { unlessDialogOpens } from './page-dialog-wait'

// Why: Chromium can't hit-test out-of-process frames on offscreen pages, or in a webview whose pane
// takes no pointer input (a background tab, a phone-driven pane), so page-level CDP mouse input over
// a cross-site frame lands in its parent. Send it to the frame's own session instead.

// A press keeps its frame until release, as Chromium's mouse capture does for a drag.
const pressedRouteByGuest = new WeakMap<WebContents, PointerRoute>()
const hoveredRouteByGuest = new WeakMap<WebContents, PointerRoute>()
// Off every frame, so a frame the pointer left clears its hover as Chromium's mouse leave does.
const OFF_FRAME_POINT = { x: -1, y: -1 }

onForgetGuestFrameSessions((webContents) => {
  // The next event that needs these frames reattaches up front, keeping its retry for a frame lost midway.
  for (const routeByGuest of [pressedRouteByGuest, hoveredRouteByGuest]) {
    const route = routeByGuest.get(webContents)
    if (route) {
      routeByGuest.set(webContents, { ...route, sessions: [] })
    }
  }
})

/** Ends a revoked press's capture; returns which of the still held `buttons` are held in its frame. */
export function endPressCapture(
  webContents: WebContents,
  frameId: string | undefined,
  buttons: number
): number {
  if (pressedRouteByGuest.get(webContents)?.frameIds.at(-1) !== frameId) {
    // A later press took the capture to another frame, and its button with it.
    return 0
  }
  if (buttons === 0) {
    pressedRouteByGuest.delete(webContents)
  }
  return buttons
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
  const hovered = hoveredRouteByGuest.get(webContents) ?? PAGE_ROUTE
  hoveredRouteByGuest.set(webContents, route)
  if (hovered.frameIds.at(-1) === route.frameIds.at(-1)) {
    return
  }
  // A crashed frame has no hover to clear, and would hold what covering it sends.
  const previous = await cutCrashedFrames(
    send,
    needsReattach(hovered) ? await reattachRoute(webContents, send, hovered) : hovered
  )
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

/** Awaits all that the page can delay, and returns the send: a press goes out in the task that calls it. */
async function prepareForRoute(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  route: PointerRoute,
  params: Record<string, unknown>,
  point: Point,
  { captured, wait }: { captured: boolean; wait: ProbeWait }
): Promise<() => Promise<unknown>> {
  // Routing and each earlier event awaited the page, which may have left the URL this input was
  // meant for or lost its remote admission; the checks throw before the send, stopping the sequence.
  const sendInput: GuestSessionCdpSender = (method, inputParams, inputSessionId) => {
    assertRemoteCliPageAccess(webContents.id)
    assertExpectedPageUrlForStep()
    return send(method, inputParams, inputSessionId)
  }
  // Input activates the frame and its ancestors, and any of them can open a file picker that only
  // its own session can catch, so cover them before the first event reaches any of them.
  const covered = await unlessDialogOpens(webContents, async () => {
    for (const frameSessionId of route.sessions) {
      await coverFrameSessionWithFileChooserInterception(webContents, frameSessionId, wait)
    }
    return true
  })
  if (!covered) {
    return () => sendInput('Input.dispatchMouseEvent', params)
  }
  if (captured) {
    // The pointer is the pressed frame's until release: a hover move would end the drag there, or
    // show it to the parent page.
    hoveredRouteByGuest.set(webContents, route)
  } else if (params.type !== 'mouseWheel' || !isButtonHeld(params)) {
    // A wheel during a drag sends none: a button-less move would end the drag.
    await moveHover(webContents, sendInput, route, point)
  }
  const sessionId = route.sessions.at(-1)
  if (!sessionId) {
    return () => sendInput('Input.dispatchMouseEvent', params)
  }
  const at = point.x < 0 || point.y < 0 ? OFF_FRAME_POINT : toFrameInput(route, point)
  const frameParams = {
    ...params,
    // Off the page (a leave, or cleanup's cancelling release) stays off the frame too.
    ...at
  }
  const sendFrameDrag = async (): Promise<boolean> => {
    const source = { frameId: route.frameIds[route.sessions.length - 1], sessionId, ...at }
    const findDragTarget = () =>
      unlessDialogOpens(webContents, async () => {
        const over = await resolvePointerRoute(webContents, send, point, { pressing: false, wait })
        return {
          frameId: over.frameIds.at(-1),
          sessionId: over.sessions.at(-1),
          ...toFrameInput(over, point)
        }
      }).catch((error: unknown) => {
        // A hung frame takes no drop; refusing the release would leave the button down in the source.
        if (isFrameUnresponsive(error)) {
          return null
        }
        throw error
      })
    const senders = { send, sendInput }
    return await sendFrameDragInput(webContents, senders, source, frameParams, findDragTarget)
  }
  if (params.type === 'mousePressed' || params.type === 'mouseReleased') {
    // Handlers run on the release too; a hover or wheel must not make the frame report the user's focus.
    await emulateFrameFocus(webContents, sendInput, sessionId)
  }
  return async () => {
    if (captured && wait === 'long' && params.type !== 'mousePressed' && (await sendFrameDrag())) {
      return {}
    }
    const result = await sendInput('Input.dispatchMouseEvent', frameParams, sessionId)
    await flushCrossSiteFrameWheelIfNeeded(webContents, sendInput, sessionId, params, at)
    return result
  }
}

export type PreparedPointerInput = {
  /** Sends a press in the calling task. */
  deliver: () => Promise<unknown>
  /** Routes again after `deliver` failed because its frame's session ended. */
  prepareAgain: () => Promise<PreparedPointerInput>
}

/** Page-level Input.dispatchMouseEvent routed into the cross-site frame under the pointer. */
export async function sendOffscreenPagePointerInput(
  ...input: Parameters<typeof prepareOffscreenPagePointerInput>
): Promise<unknown> {
  const prepared = await prepareOffscreenPagePointerInput(...input)
  try {
    return await prepared.deliver()
  } catch (error) {
    if (!isFrameSessionGone(error)) {
      throw error
    }
    return await (await prepared.prepareAgain()).deliver()
  }
}

export async function prepareOffscreenPagePointerInput(
  webContents: WebContents,
  sendCommand: GuestSessionCdpSender,
  params: Record<string, unknown>,
  options: { readDeviceMetricsEpoch?: () => number } = {}
): Promise<PreparedPointerInput> {
  const { type, x, y } = params
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y)
  ) {
    const unrouted: PreparedPointerInput = {
      deliver: () => sendCommand('Input.dispatchMouseEvent', params),
      prepareAgain: async () => unrouted
    }
    return unrouted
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
  // A desktop tab's clicks reached a briefly busy frame before Orca routed them, so wait it out too.
  const wait: ProbeWait =
    webContents.isOffscreen?.() === false && type !== 'mouseWheel' ? 'long' : 'short'
  const send = endWithFrameSession(webContents, sendCommand)
  const currentSend = guardWheelViewport(webContents, send, type === 'mouseWheel')
  const delivery = { captured: captured !== null, wait }
  const routing = { pressing: type === 'mousePressed', wait }
  const findRoute = (reattach: boolean): Promise<PointerRoute | null> =>
    unlessDialogOpens(webContents, async () => {
      if (captured) {
        const held =
          reattach || needsReattach(captured)
            ? await reattachRoute(webContents, send, captured)
            : captured
        return await remapCapturedRoute(webContents, send, await cutCrashedFrames(send, held), wait)
      }
      const resolve = (): Promise<PointerRoute> =>
        resolvePointerRoute(webContents, send, point, routing)
      return type === 'mouseWheel'
        ? await cutCrashedFrames(
            send,
            await resolveCachedWheelRoute(webContents, point, readEpoch, resolve)
          )
        : await resolve()
    })
  // While a dialog is open the page gets the event, and a captured drag keeps its frames for later.
  const routeInDialog = captured ?? PAGE_ROUTE
  if (type === 'mousePressed' && !captured) {
    forgetFrameDrag(webContents)
  }
  let route: PointerRoute = PAGE_ROUTE
  const prepareRoute = async (reattach: boolean): Promise<() => Promise<unknown>> => {
    route = (await findRoute(reattach)) ?? routeInDialog
    return await prepareForRoute(webContents, currentSend, route, params, point, delivery)
  }
  const prepareRouteAgain = async (): Promise<() => Promise<unknown>> => {
    const lost = route
    // Only the dead session is replaced, so a live one is never orphaned by a rejected event.
    const dead = lost.sessions.at(-1)
    if (dead) {
      forgetFrameSession(webContents, dead)
    }
    hoveredRouteByGuest.delete(webContents)
    invalidateWheelRouteCache(webContents)
    // A captured drag reattaches to its own frames rather than whatever is under the pointer now.
    const sendAgain = await prepareRoute(true)
    // A press goes with its removed frame; sending it again would click the page under it.
    return type === 'mousePressed' && (await isFrameRemoved(currentSend, lost, route, wait))
      ? async () => ({})
      : sendAgain
  }
  const prepared = (send: () => Promise<unknown>): PreparedPointerInput => ({
    deliver: async () => {
      const before = pressedRouteByGuest.get(webContents)
      const own = { ...route }
      if (type === 'mousePressed' || captured) {
        // Set at the send, so a late reply can't bring back a capture that cleanup ended meanwhile.
        // Keeps the remapped or reattached frames, so later held events don't repeat the recovery.
        pressedRouteByGuest.set(webContents, own)
      }
      const isCurrent = (): boolean => pressedRouteByGuest.get(webContents) === own
      try {
        const result = await send()
        if (type === 'mouseReleased' && !isButtonHeld(params) && isCurrent()) {
          pressedRouteByGuest.delete(webContents)
        }
        return result
      } catch (error) {
        // Only delivered input moves the capture: a refused release keeps it for cleanup's release.
        if (isCurrent()) {
          if (before) {
            pressedRouteByGuest.set(webContents, before)
          } else {
            pressedRouteByGuest.delete(webContents)
          }
        }
        throw error
      }
    },
    prepareAgain: async () => prepared(await prepareRouteAgain())
  })
  try {
    return prepared(await prepareRoute(false))
  } catch (error) {
    if (!isFrameSessionGone(error)) {
      throw error
    }
    return prepared(await prepareRouteAgain())
  }
}
