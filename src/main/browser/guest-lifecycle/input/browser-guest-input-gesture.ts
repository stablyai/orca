import type { WebContents } from 'electron'
import { isAgentInjectingInput } from '../../cdp/input/agent-input-injection'
import { BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL } from '../../../../shared/browser/guest-lifecycle/browser-guest-link-chord-click'
import { isSystemBrowserLinkChord } from './browser-guest-link-chord'
import {
  BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL,
  createNoOpenerNavigationTracker,
  type NoOpenerNavigationTracker
} from '../../../../shared/browser/guest-lifecycle/browser-guest-noopener-navigation'

// Window-open details lack user activation; track browser-process input instead of page events.
const ACTIVATING_MOUSE_TYPES: ReadonlySet<string> = new Set(['mouseDown', 'mouseUp'])
const ACTIVATING_OTHER_INPUT_TYPES: ReadonlySet<string> = new Set([
  'keyDown',
  'rawKeyDown',
  'char',
  'touchStart',
  'touchEnd',
  'gestureTap',
  'pointerDown',
  'pointerUp'
])

export const BROWSER_GUEST_INPUT_GESTURE_WINDOW_MS = 1_000

/** Whether activation observed at `observedAt` still lets the page act on it. */
export function isRecentBrowserGuestInput(observedAt: number, now: number): boolean {
  const elapsed = now - observedAt
  return elapsed >= 0 && elapsed <= BROWSER_GUEST_INPUT_GESTURE_WINDOW_MS
}

// Matches Blink's transient user activation lifespan (`UserActivation::kActivationLifespan`).
const BROWSER_GUEST_USER_ACTIVATION_WINDOW_MS = 5_000

export type ActivatingBrowserGuestInputKind = 'mouse' | 'other'

// Why no releases or char: a press observed after the press that caused something (a toolbar
// click or Enter opening a popup) must not also undo it.
const PRESS_MOUSE_TYPES: ReadonlySet<string> = new Set(['mouseDown'])
const PRESS_OTHER_INPUT_TYPES: ReadonlySet<string> = new Set([
  'rawKeyDown',
  'keyDown',
  'touchStart',
  'gestureTap'
])

const GESTURE_START_TYPES: ReadonlySet<Electron.InputEvent['type']> = new Set([
  'mouseDown',
  'rawKeyDown',
  'keyDown',
  'touchStart',
  'pointerDown'
])

type BrowserInputListener = (
  ...event:
    | [kind: 'mouse', input: Electron.MouseInputEvent]
    | [kind: 'other', input: Electron.InputEvent]
) => void

function onBrowserInputOfTypes(
  contents: WebContents,
  mouseTypes: ReadonlySet<string>,
  otherTypes: ReadonlySet<string>,
  listener: BrowserInputListener
): () => void {
  // Why: input-event only sees the main frame's widget, so clicks in out-of-process (cross-site
  // or sandboxed) frames reach before-mouse-event alone.
  const onMouse = (_event: Electron.Event, mouse: Electron.MouseInputEvent): void => {
    if (mouseTypes.has(mouse.type)) {
      listener('mouse', mouse)
    }
  }
  const onInput = (_event: Electron.Event, input: Electron.InputEvent): void => {
    if (otherTypes.has(input.type)) {
      listener('other', input)
    }
  }
  contents.on('before-mouse-event', onMouse)
  contents.on('input-event', onInput)
  return () => {
    try {
      contents.off('before-mouse-event', onMouse)
      contents.off('input-event', onInput)
    } catch {
      // Contents may already be destroyed.
    }
  }
}

/** Calls `listener` for each click in any of the page's frames, and each key press or tap in its main frame. */
export function onActivatingBrowserGuestInput(
  contents: WebContents,
  listener: BrowserInputListener
): () => void {
  return onBrowserInputOfTypes(
    contents,
    ACTIVATING_MOUSE_TYPES,
    ACTIVATING_OTHER_INPUT_TYPES,
    listener
  )
}

/** Like onActivatingBrowserGuestInput, but only for presses: mouse down, key down and touch start or tap. */
export function onBrowserInputPress(
  contents: WebContents,
  listener: (kind: ActivatingBrowserGuestInputKind) => void
): () => void {
  return onBrowserInputOfTypes(
    contents,
    PRESS_MOUSE_TYPES,
    PRESS_OTHER_INPUT_TYPES,
    (kind, _input) => listener(kind)
  )
}

export { isSystemBrowserLinkChord }

export type LastBrowserGuestInput = {
  at: number
  startedAt: number
  byAgent: boolean
  guestWebContentsId: number
}

// Why per session: an extension reacts to its profile's pages without knowing which input set it off.
const lastInputBySession = new WeakMap<Electron.Session, LastBrowserGuestInput>()

const lastDesktopUserInputStartedAtByGuest = new WeakMap<WebContents, number>()

/** When the most recent gesture from this desktop's user began. */
export function getLastDesktopUserInputStartedAt(guest: WebContents): number | null {
  return lastDesktopUserInputStartedAtByGuest.get(guest) ?? null
}

function noteSessionInput(
  contents: WebContents,
  input: Electron.InputEvent,
  at: number,
  byAgent: boolean,
  startedAt = at
): void {
  let gestureStartedAt = startedAt
  if (!byAgent && GESTURE_START_TYPES.has(input.type)) {
    if (input.modifiers?.includes('isautorepeat')) {
      gestureStartedAt = lastDesktopUserInputStartedAtByGuest.get(contents) ?? startedAt
    } else {
      lastDesktopUserInputStartedAtByGuest.set(contents, startedAt)
    }
  }
  if (contents.session) {
    lastInputBySession.set(contents.session, {
      at,
      startedAt: gestureStartedAt,
      byAgent,
      guestWebContentsId: contents.id
    })
  }
}

/** For windows with no guest policies (extension popups and popouts): their clicks count for the session too. */
export function recordBrowserSessionInput(contents: WebContents): void {
  onActivatingBrowserGuestInput(contents, (_kind, input) =>
    noteSessionInput(contents, input, Date.now(), isAgentInjectingInput(contents))
  )
}

/** The latest activating input any guest in `session` received, and who sent it. */
export function getLastBrowserGuestInputInSession(
  session: Electron.Session
): LastBrowserGuestInput | null {
  return lastInputBySession.get(session) ?? null
}

/** A recent activating input; `byAgent` when an agent or remote viewer sent it, not this desktop's user. */
export type ObservedBrowserGuestGesture = {
  byAgent: boolean
  /** Its sender works with this desktop's windows: the user, or an agent's command on a page shown here, not a paired viewer. */
  fromThisDesktop: boolean
  /** The guest preload reported the system-browser chord for the desktop mouse click main observed. */
  systemBrowserChord: boolean
}

export type ObservedBrowserGuestWindowOpen = {
  /** Recent input within 1,000 ms (trusted for chords, foreground focus, and immediate opens). */
  observed: ObservedBrowserGuestGesture | null
  /** Desktop-shown input still within Chromium's 5,000 ms transient user activation window. */
  desktopUserActivation: boolean
}

const domActivationsByGuest = new WeakMap<WebContents, number>()

/** A DOM-activated tap fires no guest input event; drop earlier input so the tap cannot inherit its sender. */
export function forgetBrowserGuestInputGestures(guest: WebContents): void {
  domActivationsByGuest.set(guest, (domActivationsByGuest.get(guest) ?? 0) + 1)
}

export type BrowserGuestInputGesture = {
  /** Single-use: one observed click cannot be replayed into a second window or tab. */
  consume: () => ObservedBrowserGuestGesture | null
  /** Single-use: consumes the observed click for a window-open decision, keeping desktop transient activation. */
  consumeWindowOpen: () => ObservedBrowserGuestWindowOpen
  /** Single-use: matches a pending preload-reported noopener link or form navigation for this request. */
  consumeNoOpenerNavigation: NoOpenerNavigationTracker['consume']
  hasRestrictedSandbox: NoOpenerNavigationTracker['hasRestrictedSandbox']
  dispose: () => void
}

export function trackBrowserGuestInputGesture(
  guest: WebContents,
  {
    now = Date.now,
    onActivatingInput,
    isAgentCommandShownHere
  }: {
    now?: () => number
    onActivatingInput?: (byAgent: boolean) => void
    /** An agent's command, not a paired viewer's relayed input, is driving this page, and this desktop shows it. */
    isAgentCommandShownHere?: (guestWebContentsId: number) => boolean
  } = {}
): BrowserGuestInputGesture {
  let lastGestureAt: number | null = null
  let lastGestureKind: ActivatingBrowserGuestInputKind | null = null
  let lastGestureByAgent = false
  let lastGestureFromThisDesktop = false
  let lastGestureDesktopUserActivation = false
  let lastGestureSystemBrowserChord = false
  let lastGestureDomActivations = 0
  const noOpener = createNoOpenerNavigationTracker(now, isRecentBrowserGuestInput)
  let unsubscribe: (() => void) | null = null
  let stopInput: (() => void) | null = null
  const mousePresses = new Map<
    Electron.MouseInputEvent['button'],
    { at: number; byAgent: boolean }
  >()
  try {
    stopInput = onActivatingBrowserGuestInput(guest, (kind, input) => {
      lastGestureAt = now()
      lastGestureKind = kind
      lastGestureSystemBrowserChord = false
      noOpener.record(null)
      lastGestureDomActivations = domActivationsByGuest.get(guest) ?? 0
      lastGestureByAgent = isAgentInjectingInput(guest)
      lastGestureFromThisDesktop =
        !lastGestureByAgent || isAgentCommandShownHere?.(guest.id) === true
      lastGestureDesktopUserActivation = lastGestureFromThisDesktop
      let startedAt = lastGestureAt
      if (kind === 'mouse' && input.type === 'mouseDown') {
        mousePresses.set(input.button, { at: startedAt, byAgent: lastGestureByAgent })
      } else if (kind === 'mouse' && input.type === 'mouseUp') {
        const press = mousePresses.get(input.button)
        mousePresses.delete(input.button)
        if (press?.byAgent === lastGestureByAgent) {
          startedAt = press.at
        }
      }
      noteSessionInput(guest, input, lastGestureAt, lastGestureByAgent, startedAt)
      onActivatingInput?.(lastGestureByAgent)
    })
    // The preload click report follows main's mouseUp, so it can only qualify a recent desktop mouse click.
    const onGuestIpcMessage = (e: Electron.IpcMainEvent, ch: string, payload: unknown): void => {
      if (ch === BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL) {
        noOpener.record(payload, e)
        return
      }
      if (
        ch === BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL &&
        lastGestureAt !== null &&
        lastGestureKind === 'mouse' &&
        !lastGestureByAgent &&
        isRecentBrowserGuestInput(lastGestureAt, now()) &&
        lastGestureDomActivations === (domActivationsByGuest.get(guest) ?? 0)
      ) {
        lastGestureSystemBrowserChord = isSystemBrowserLinkChord(payload)
      }
    }
    const onDidNavigate = (): void => {
      noOpener.reset()
      lastGestureDesktopUserActivation = false
    }
    guest.on('ipc-message', onGuestIpcMessage)
    guest.on('did-navigate', onDidNavigate)
    const releaseInput = stopInput
    unsubscribe = () => {
      releaseInput()
      try {
        guest.off('ipc-message', onGuestIpcMessage)
        guest.off('did-navigate', onDidNavigate)
      } catch {
        // Contents may already be destroyed.
      }
    }
  } catch {
    stopInput?.()
    // Fail closed: an unobservable input stream never counts as a gesture.
  }
  const consumeWindowOpen = (): ObservedBrowserGuestWindowOpen => {
    const observedAt = lastGestureAt
    const systemBrowserChord = lastGestureSystemBrowserChord
    const hasDesktopUserActivation = lastGestureDesktopUserActivation
    lastGestureAt = null
    lastGestureKind = null
    lastGestureDesktopUserActivation = false
    lastGestureSystemBrowserChord = false
    if (
      !unsubscribe ||
      observedAt === null ||
      lastGestureDomActivations !== (domActivationsByGuest.get(guest) ?? 0)
    ) {
      return { observed: null, desktopUserActivation: false }
    }
    const elapsed = now() - observedAt
    const recent = elapsed >= 0 && elapsed <= BROWSER_GUEST_INPUT_GESTURE_WINDOW_MS
    const observed = recent
      ? {
          byAgent: lastGestureByAgent,
          fromThisDesktop: lastGestureFromThisDesktop,
          systemBrowserChord
        }
      : null
    const desktopUserActivation =
      hasDesktopUserActivation && elapsed >= 0 && elapsed <= BROWSER_GUEST_USER_ACTIVATION_WINDOW_MS
    return { observed, desktopUserActivation }
  }
  return {
    consume: () => consumeWindowOpen().observed,
    consumeWindowOpen,
    consumeNoOpenerNavigation: (request) => (unsubscribe ? noOpener.consume(request) : null),
    hasRestrictedSandbox: noOpener.hasRestrictedSandbox,
    dispose: () => {
      lastGestureAt = null
      lastGestureKind = null
      lastGestureDesktopUserActivation = false
      lastGestureSystemBrowserChord = false
      noOpener.reset()
      unsubscribe?.()
      unsubscribe = null
    }
  }
}
