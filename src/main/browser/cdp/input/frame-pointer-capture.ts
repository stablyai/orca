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

import type { HeldInputRelease } from '../../routing/input-ownership/remote-cli-page-admission'

// Admission owns the release before the debugger answers. Only that exact release can
// cancel the sent press. Page routing starts using it only after successful delivery.
export type PointerPress = {
  session?: string
  route?: PointerRoute
  retired?: boolean
}
const sent = new WeakMap<HeldInputRelease, PointerPress>()
type Captures = Record<CdpPointerOwner, Map<CdpPointerButton, PointerPress>>
const captures = new WeakMap<WebContents, Captures>()
const lastInput = new WeakMap<WebContents, symbol>()

export function submittingPointer(
  guest: WebContents,
  release?: HeldInputRelease,
  session?: string
) {
  lastInput.delete(guest)
  if (!release) {
    return
  }
  const press = { session }
  sent.set(release, press)
  return press
}

type PressEntry = [CdpPointerButton, PointerPress]
function sharedRoute(entries: PressEntry[]) {
  const route = entries[0]?.[1].route
  return entries.every(([, press]) => press.route === route) ? route : undefined
}

function retireButton(
  guest: WebContents,
  pair: Captures,
  owner: CdpPointerOwner,
  button: CdpPointerButton
) {
  const agent = pair.agent.get(button)
  if (agent) {
    agent.retired = true
    pair.agent.delete(button)
    if (owner === 'person') {
      releaseCdpPointerButton(cdpPointerStateFor(guest, 'agent'), button)
    }
  }
  pair[owner].delete(button)
}

// Snapshot before any await. Omitted buttons are neutral in CDP. A neutral
// release may retire a whole chord, but never guess between independent drags.
export function planPointerRelease(
  guest: WebContents,
  owner: CdpPointerOwner,
  params: Record<string, unknown>,
  intent: unknown = params.button,
  session?: string
) {
  const pair = captures.get(guest)
  if (!pair || params.type !== 'mouseReleased') {
    return
  }
  const held = pair[owner]
  const remaining = typeof params.buttons === 'number' ? params.buttons : 0
  const named = intent !== undefined && intent !== 'none'
  const dropped = [...held].filter(
    ([button, press]) =>
      (session === undefined ? !!press.route : !press.route && press.session === session) &&
      !(remaining & cdpPointerButtonMask(button))
  )
  const route = sharedRoute(dropped)
  if (!named && !route && !session) {
    return
  }
  const buttons = named ? [normalizeCdpPointerButton(String(intent))] : dropped.map(([b]) => b)
  const before = buttons.map((button) => ({
    button,
    prior: held.get(button),
    agent: pair.agent.get(button)
  }))
  return {
    route: named ? before[0]?.prior?.route : route,
    commit: () => {
      for (const { button, prior, agent } of before) {
        // A delayed reset cannot release a successor that now owns the button.
        if (held.get(button) === prior && pair.agent.get(button) === agent) {
          retireButton(guest, pair, owner, button)
        }
      }
    }
  }
}

export function capturedPointerRoute(
  guest: WebContents,
  owner: CdpPointerOwner,
  params: Record<string, unknown>
) {
  const held = captures.get(guest)?.[owner]
  if (!held || typeof params.buttons !== 'number' || !params.buttons) {
    return
  }
  const button = normalizeCdpPointerButton(String(params.button))
  const pressed = params.type === 'mousePressed' ? cdpPointerButtonMask(button) : 0
  const buttons = params.buttons & ~pressed
  if (
    params.type === 'mouseMoved' &&
    params.button !== undefined &&
    params.button !== 'none' &&
    buttons & cdpPointerButtonMask(button)
  ) {
    return held.get(button)?.route
  }
  return sharedRoute([...held].filter(([b, p]) => p.route && buttons & cdpPointerButtonMask(b)))
}

export function takeAgentPress(
  guest: WebContents,
  button: CdpPointerButton,
  release: HeldInputRelease
) {
  const press = sent.get(release)
  if (!press || press.retired) {
    return
  }
  press.retired = true
  const held = captures.get(guest)?.agent
  if (held?.get(button) === press) {
    held.delete(button)
  }
  return press
}

export function notePointerDelivery(
  guest: WebContents,
  owner: CdpPointerOwner,
  params: Record<string, unknown>,
  route: PointerRoute | string,
  intentButton: unknown = params.button,
  press?: PointerPress,
  captured?: PointerRoute | null,
  release?: ReturnType<typeof planPointerRelease>
): void {
  if (press?.retired) {
    return
  }
  const pair: Captures = captures.get(guest) ?? { agent: new Map(), person: new Map() }
  if (params.type === 'mouseReleased') {
    release?.commit()
  } else if (params.type === 'mousePressed' && intentButton !== 'none' && press) {
    const button = normalizeCdpPointerButton(String(intentButton))
    retireButton(guest, pair, owner, button)
    if (typeof route !== 'string') {
      press.route = route
    }
    pair[owner].set(button, press)
    captures.set(guest, pair)
  }
  if (typeof route === 'string' || !captured) {
    return
  }
  // A chord or drag may have reattached to a new session for the captured frame.
  for (const [b, held] of pair[owner]) {
    if (
      held.route === captured &&
      typeof params.buttons === 'number' &&
      params.buttons & cdpPointerButtonMask(b)
    ) {
      held.route = route
      held.session = route.sessions.at(-1)
    }
  }
}

const reset = { type: 'mouseMoved', x: -1, y: -1, button: 'none', buttons: 0 }

// Keep a click's neutral release and reset on the receiving session. A failed
// reset cannot undo a successful release or delay the page queue indefinitely.
export async function resetAfterRelease(
  guest: WebContents,
  release: Promise<unknown>,
  send: GuestSessionCdpSender,
  session: string | undefined,
  modifiers: unknown
) {
  const marker = Symbol()
  lastInput.set(guest, marker)
  const result = await release
  if (lastInput.get(guest) === marker) {
    await settle(send('Input.dispatchMouseEvent', { ...reset, modifiers }, session))
  }
  return result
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
  target: PointerPress
) {
  const frameId = target.route?.frameIds.at(-1)
  const marker = Symbol()
  lastInput.set(guest, marker)
  let session = target.session
  const dispatch = (event: Record<string, unknown>) =>
    send('Input.dispatchMouseEvent', event, session).catch((error: unknown) => {
      if (isSessionGone(error)) {
        return SESSION_GONE
      }
      throw error
    })
  const cancel = async () => {
    const request = dispatch(params)
    const result = await settle(request)
    if (params.buttons === 0 && result.outcome === 'timeout') {
      // Don't block admission, retry an ambiguous release or reset a newer gesture.
      void request
        .then(async (value) => {
          const held = captures.get(guest)
          if (
            value !== SESSION_GONE &&
            lastInput.get(guest) === marker &&
            !held?.agent.size &&
            !held?.person.size &&
            guest.debugger.isAttached()
          ) {
            await settle(dispatch(reset))
          }
        })
        .catch(() => {})
    }
    return result
  }
  let release = await cancel()
  // A short-lived debugger lease can expire while the original frame is still alive.
  // Retry only a definite rejection, never an ambiguous timeout or a different target.
  if (release.outcome === 'ok' && release.value === SESSION_GONE && session && frameId) {
    forgetFrameSession(guest, session)
    const targets = await crossSiteFrameTargets(guest, send, { refresh: true })
    if (!targets.has(frameId)) {
      return
    }
    const renewed = await frameSessionFor(guest, send, frameId)
    if (!renewed) {
      return
    }
    session = renewed
    if (lastInput.get(guest) !== marker) {
      return
    }
    release = await cancel()
  }
  if (release.outcome !== 'ok' || release.value === SESSION_GONE) {
    return
  }
  if (params.buttons === 0 && lastInput.get(guest) === marker) {
    await settle(dispatch(reset))
  }
  return release.value
}
