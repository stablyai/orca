import {
  crossSiteFrameTargets,
  forgetFrameSession,
  frameSessionFor,
  settle,
  type GuestSessionCdpSender
} from './guest-frame-input-sessions'
import type { WebContents } from 'electron'
import {
  cdpPointerStateFor,
  releaseCdpPointerButton,
  type CdpPointerOwner
} from './cdp-pointer-input'
import {
  cdpPointerButtonMask,
  normalizeCdpPointerButton,
  type CdpPointerButton
} from './cdp-pointer-targets'
import type { PointerRoute } from './cross-site-frame-wheel-flush'

// The raw debugger path can send a press without setting the command-layer pointer state.
// Track only delivered buttons here, so a rejected press cannot take over a gesture.
type Capture = { route: PointerRoute; buttons: number }
type Captures = Partial<Record<CdpPointerOwner, Capture>> & {
  direct?: Map<CdpPointerButton, string>
}
const captures = new WeakMap<WebContents, Captures>()

export function capturedPointerRoute(guest: WebContents, owner: CdpPointerOwner) {
  return captures.get(guest)?.[owner]?.route
}

function releaseCapturedAgentButton(guest: WebContents, button: CdpPointerButton) {
  const pair = captures.get(guest)
  const session = pair?.direct?.get(button)
  if (session) {
    pair?.direct?.delete(button)
    return { session, frameId: undefined }
  }
  const held = pair?.agent
  const mask = cdpPointerButtonMask(button)
  if (!pair || !held || !(held.buttons & mask)) {
    return undefined
  }
  held.buttons &= ~mask
  if (!held.buttons) {
    delete pair.agent
  }
  return { session: held.route.sessions.at(-1), frameId: held.route.frameIds.at(-1) }
}

export function notePointerDelivery(
  guest: WebContents,
  owner: CdpPointerOwner,
  params: Record<string, unknown>,
  route: PointerRoute | string,
  intentButton: unknown = params.button
): void {
  const pair = captures.get(guest) ?? {}
  const button = normalizeCdpPointerButton(String(intentButton))
  if (
    intentButton !== 'none' &&
    (params.type === 'mousePressed' || params.type === 'mouseReleased')
  ) {
    // Admission transfers the original button even if a cancel was normalized to 'none'.
    if (owner === 'person' && releaseCapturedAgentButton(guest, button)) {
      releaseCdpPointerButton(cdpPointerStateFor(guest, 'agent'), button)
    }
    if (owner === 'agent') {
      pair.direct?.delete(button)
      if (typeof route === 'string') {
        releaseCapturedAgentButton(guest, button)
        if (params.type === 'mousePressed') {
          // An explicit CDP session bypasses hit testing and is not a page-level drag.
          pair.direct ??= new Map()
          pair.direct.set(button, route)
          captures.set(guest, pair)
        }
      }
    }
  }
  if (typeof route === 'string') {
    return
  }
  const held = typeof params.buttons === 'number' ? params.buttons : 0
  if (params.type === 'mouseReleased' && !held) {
    delete pair[owner]
  } else {
    const buttons = params.type === 'mousePressed' ? held | cdpPointerButtonMask(button) : held
    pair[owner] = { route, buttons }
    captures.set(guest, pair)
  }
}

// Chromium's reply when a frame navigated away or the debugger reattached since the session opened.
export function isSessionGone(error: unknown): boolean {
  return error instanceof Error && /session with given id not found/i.test(error.message)
}

const SESSION_GONE = Symbol('session gone')

// Cleanup already knows the receiving session and uses off-page coordinates. Don't probe
// layout, re-hit-test, reattach a missing frame's parent, or let a stalled reply hold the queue.
export async function cancelAgentPress(
  guest: WebContents,
  send: GuestSessionCdpSender,
  params: Record<string, unknown>,
  button: CdpPointerButton
) {
  const target = releaseCapturedAgentButton(guest, button)
  if (!target) {
    return
  }
  let session = target.session
  const dispatch = (event: Record<string, unknown>) =>
    settle(
      send('Input.dispatchMouseEvent', event, session).catch((error: unknown) => {
        if (isSessionGone(error)) {
          return SESSION_GONE
        }
        throw error
      })
    )
  let release = await dispatch(params)
  // A short-lived debugger lease can expire while the original frame is still alive.
  // Retry only a definite rejection, never an ambiguous timeout or a different target.
  if (release.outcome === 'ok' && release.value === SESSION_GONE && session && target.frameId) {
    forgetFrameSession(guest, session)
    const targets = await crossSiteFrameTargets(guest, send, { refresh: true })
    if (!targets.has(target.frameId)) {
      return
    }
    const renewed = await frameSessionFor(guest, send, target.frameId)
    if (!renewed) {
      return
    }
    session = renewed
    release = await dispatch(params)
  }
  if (release.outcome !== 'ok' || release.value === SESSION_GONE) {
    return
  }
  if (params.buttons === 0) {
    await dispatch({ type: 'mouseMoved', x: -1, y: -1, button: 'none', buttons: 0 })
  }
  return release.value
}
