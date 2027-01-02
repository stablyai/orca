import type { WebContents } from 'electron'
import { isAgentInjectingInput } from '../../cdp/input/agent-input-injection'
import { onFramePointer } from './browser-guest-frame-pointer'
import {
  BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL,
  type BrowserGuestLinkChordClick
} from '#shared/browser/guest-lifecycle/browser-guest-link-chord-click'
import {
  BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL,
  createNoOpenerNavigationTracker,
  type NoOpenerNavigationTracker
} from '#shared/browser/guest-lifecycle/browser-guest-noopener-navigation'

// Window-open details lack user activation; track browser-process input instead of page events.
const ACTIVATING_MOUSE_TYPES: ReadonlySet<string> = new Set(['mouseDown', 'mouseUp'])
const ACTIVATING_KEY_TYPES: ReadonlySet<string> = new Set(['keyDown'])
const ACTIVATING_OTHER_INPUT_TYPES: ReadonlySet<string> = new Set([
  'char',
  'touchStart',
  'touchEnd',
  'gestureTap',
  'pointerDown',
  'pointerUp'
])

export const BROWSER_GUEST_INPUT_GESTURE_WINDOW_MS = 1_000
// Exported for popup activation callers alongside isRecentBrowserGuestPopupInput (inside Chromium's 5s transient activation window).
export const BROWSER_GUEST_POPUP_GESTURE_WINDOW_MS = 4_500

/** Whether activation observed at `observedAt` still lets the page act on it. */
export function isRecentBrowserGuestInput(observedAt: number, now: number): boolean {
  const elapsed = now - observedAt
  return elapsed >= 0 && elapsed <= BROWSER_GUEST_INPUT_GESTURE_WINDOW_MS
}

/** Whether activation observed at `observedAt` still falls inside Chromium's transient popup window. */
export function isRecentBrowserGuestPopupInput(observedAt: number, now: number): boolean {
  const elapsed = now - observedAt
  return elapsed >= 0 && elapsed <= BROWSER_GUEST_POPUP_GESTURE_WINDOW_MS
}

type ActivatingBrowserGuestInputKind = 'mouse' | 'other'

// Why no releases or char: a press observed after the press that caused something (a toolbar
// click or Enter opening a popup) must not also undo it.
const PRESS_MOUSE_TYPES: ReadonlySet<string> = new Set(['mouseDown'])
const PRESS_KEY_TYPES: ReadonlySet<string> = new Set(['keyDown'])
const PRESS_OTHER_INPUT_TYPES: ReadonlySet<string> = new Set(['touchStart', 'gestureTap'])

const GESTURE_START_TYPES: ReadonlySet<string> = new Set([
  'mouseDown',
  'keyDown',
  'touchStart',
  'pointerDown'
])

type OtherBrowserInput = Electron.InputEvent | Electron.Input

type BrowserInputListener = (
  ...event:
    | [kind: 'mouse', input: Electron.MouseInputEvent]
    | [kind: 'other', input: OtherBrowserInput]
) => void

type BrowserInputCommit = () => void

type BrowserInputObserver = (
  ...event:
    | [kind: 'mouse', input: Electron.MouseInputEvent]
    | [kind: 'other', input: OtherBrowserInput]
) => BrowserInputCommit | void

let nextInputSeq = 0

function isAutoRepeatInput(input: OtherBrowserInput): boolean {
  return (
    ('isAutoRepeat' in input && input.isAutoRepeat === true) ||
    ('modifiers' in input && input.modifiers?.includes('isautorepeat') === true)
  )
}

function onBrowserInputOfTypes(
  contents: WebContents,
  mouseTypes: ReadonlySet<string>,
  keyTypes: ReadonlySet<string>,
  otherTypes: ReadonlySet<string>,
  observe: BrowserInputObserver
): () => void {
  // Why: input-event only sees the main frame's widget, so OOPIF clicks/keys reach before-*-event
  // alone; native keys stay on before-input-event to avoid doubles, while injected keys bypass it.
  let disposed = false
  const onMouse = (_event: Electron.Event, mouse: Electron.MouseInputEvent): void => {
    if (!disposed && mouseTypes.has(mouse.type)) {
      observe('mouse', mouse)?.()
    }
  }
  const onBeforeInput = (event: Electron.Event, input: Electron.Input): void => {
    if (
      disposed ||
      event.defaultPrevented ||
      !keyTypes.has(input.type) ||
      isAutoRepeatInput(input) ||
      contents.isDestroyed()
    ) {
      return
    }
    const commit = observe('other', input)
    if (!commit) {
      return
    }
    // Wait for later synchronous before-input-event listeners (shortcuts, grab Escape) to preventDefault().
    queueMicrotask(() => {
      if (disposed || event.defaultPrevented || contents.isDestroyed()) {
        return
      }
      commit()
    })
  }
  const onInput = (_event: Electron.Event, input: Electron.InputEvent): void => {
    if (disposed || isAutoRepeatInput(input)) {
      return
    }
    const isInjectedKeyDown =
      (input.type === 'keyDown' || input.type === 'rawKeyDown') &&
      keyTypes.has('keyDown') &&
      isAgentInjectingInput(contents)
    if (otherTypes.has(input.type) || isInjectedKeyDown) {
      observe('other', input)?.()
    }
  }
  contents.on('before-mouse-event', onMouse)
  contents.on('before-input-event', onBeforeInput)
  contents.on('input-event', onInput)
  return () => {
    disposed = true
    try {
      contents.off('before-mouse-event', onMouse)
      contents.off('before-input-event', onBeforeInput)
      contents.off('input-event', onInput)
    } catch {
      // Contents may already be destroyed.
    }
  }
}

/** Calls `listener` for each click or key press in any of the page's frames, and each tap in its main frame. */
export function onActivatingBrowserGuestInput(
  contents: WebContents,
  listener: BrowserInputListener
): () => void {
  return onBrowserInputOfTypes(
    contents,
    ACTIVATING_MOUSE_TYPES,
    ACTIVATING_KEY_TYPES,
    ACTIVATING_OTHER_INPUT_TYPES,
    (...event) =>
      () =>
        listener(...event)
  )
}

/** Like onActivatingBrowserGuestInput, but only for presses: mouse down, key down and touch start or tap. */
export function onBrowserInputPress(
  contents: WebContents,
  listener: (kind: ActivatingBrowserGuestInputKind, byAgent: boolean) => void
): () => void {
  return onBrowserInputOfTypes(
    contents,
    PRESS_MOUSE_TYPES,
    PRESS_KEY_TYPES,
    PRESS_OTHER_INPUT_TYPES,
    (kind, _input) => {
      const byAgent = isAgentInjectingInput(contents)
      return () => listener(kind, byAgent)
    }
  )
}

function parseBrowserGuestLinkChordClick(payload: unknown): BrowserGuestLinkChordClick | null {
  if (typeof payload !== 'object' || payload === null) {
    return null
  }
  if (
    !Object.hasOwn(payload, 'shiftKey') ||
    !Object.hasOwn(payload, 'metaKey') ||
    !Object.hasOwn(payload, 'ctrlKey') ||
    !Object.hasOwn(payload, 'altKey')
  ) {
    return null
  }
  return {
    shiftKey: 'shiftKey' in payload && payload.shiftKey === true,
    metaKey: 'metaKey' in payload && payload.metaKey === true,
    ctrlKey: 'ctrlKey' in payload && payload.ctrlKey === true,
    altKey: 'altKey' in payload && payload.altKey === true
  }
}

/** Shift+Cmd (Shift+Ctrl off macOS) on a click sends the link to the system browser, as elsewhere in Orca. */
export function isSystemBrowserLinkChord(
  payload: unknown,
  platform: NodeJS.Platform = process.platform
): boolean {
  const parsed = parseBrowserGuestLinkChordClick(payload)
  if (!parsed || !parsed.shiftKey || parsed.altKey) {
    return false
  }
  return platform === 'darwin'
    ? parsed.metaKey && !parsed.ctrlKey
    : parsed.ctrlKey && !parsed.metaKey
}

type LastBrowserGuestInput = {
  at: number
  startedAt: number
  byAgent: boolean
  guestWebContentsId: number
}

// Why per session: an extension reacts to its profile's pages without knowing which input set it off.
const lastInputBySession = new WeakMap<Electron.Session, LastBrowserGuestInput>()
const lastInputSeqBySession = new WeakMap<Electron.Session, number>()

const lastDesktopUserInputStartedAtByGuest = new WeakMap<WebContents, number>()
const lastDesktopUserInputSeqByGuest = new WeakMap<WebContents, number>()

/** When the most recent gesture from this desktop's user began. */
export function getLastDesktopUserInputStartedAt(guest: WebContents): number | null {
  return lastDesktopUserInputStartedAtByGuest.get(guest) ?? null
}

function noteSessionInput(
  contents: WebContents,
  input: Electron.MouseInputEvent | OtherBrowserInput,
  at: number,
  byAgent: boolean,
  startedAt = at,
  seq = ++nextInputSeq
): void {
  if (
    !byAgent &&
    GESTURE_START_TYPES.has(input.type) &&
    seq >= (lastDesktopUserInputSeqByGuest.get(contents) ?? 0)
  ) {
    lastDesktopUserInputSeqByGuest.set(contents, seq)
    lastDesktopUserInputStartedAtByGuest.set(contents, startedAt)
  }
  if (contents.session && seq >= (lastInputSeqBySession.get(contents.session) ?? 0)) {
    lastInputSeqBySession.set(contents.session, seq)
    lastInputBySession.set(contents.session, {
      at,
      startedAt,
      byAgent,
      guestWebContentsId: contents.id
    })
  }
}

/** For windows with no guest policies (extension popups and popouts): their clicks count for the session too. */
export function recordBrowserSessionInput(contents: WebContents): void {
  onBrowserInputOfTypes(
    contents,
    ACTIVATING_MOUSE_TYPES,
    ACTIVATING_KEY_TYPES,
    ACTIVATING_OTHER_INPUT_TYPES,
    (_kind, input) => {
      const seq = ++nextInputSeq
      const at = Date.now()
      const byAgent = isAgentInjectingInput(contents)
      const domActivations = domActivationsByGuest.get(contents) ?? 0
      return () => {
        if (domActivations !== (domActivationsByGuest.get(contents) ?? 0)) {
          return
        }
        noteSessionInput(contents, input, at, byAgent, at, seq)
      }
    }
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

type ObservedBrowserGuestPopupGesture = ObservedBrowserGuestGesture & {
  /** Observed past the 1s activation window, still within Chromium's 4.5s transient popup window. */
  late: boolean
}

const domActivationsByGuest = new WeakMap<WebContents, number>()

/** A DOM-activated tap fires no guest input event; drop earlier input so the tap cannot inherit its sender. */
export function forgetBrowserGuestInputGestures(guest: WebContents): void {
  domActivationsByGuest.set(guest, (domActivationsByGuest.get(guest) ?? 0) + 1)
}

export type BrowserGuestInputGesture = {
  /** Single-use: one observed click cannot be replayed into a second window or tab. */
  consume: () => ObservedBrowserGuestGesture | null
  /** Single-use: like `consume`, but also reports late input within Chromium's 4.5s transient popup window. */
  consumeForPopup: () => ObservedBrowserGuestPopupGesture | null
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
  let lastGestureSystemBrowserChord = false
  let lastGestureDomActivations = 0
  let lastCommittedSeq = 0
  const noOpener = createNoOpenerNavigationTracker(now, isRecentBrowserGuestInput)
  let unsubscribe: (() => void) | null = null
  let stopInput: (() => void) | null = null
  const mousePresses = new Map<
    Electron.MouseInputEvent['button'],
    { at: number; byAgent: boolean }
  >()
  try {
    const observeInput = (
      ...[kind, input]: Parameters<BrowserInputListener>
    ): BrowserInputCommit => {
      const seq = ++nextInputSeq
      const observedAt = now()
      const byAgent = isAgentInjectingInput(guest)
      const fromThisDesktop = !byAgent || isAgentCommandShownHere?.(guest.id) === true
      const domActivations = domActivationsByGuest.get(guest) ?? 0
      return () => {
        if (
          !unsubscribe ||
          seq < lastCommittedSeq ||
          domActivations !== (domActivationsByGuest.get(guest) ?? 0)
        ) {
          return
        }
        lastCommittedSeq = seq
        lastGestureAt = observedAt
        lastGestureKind = kind
        lastGestureSystemBrowserChord = false
        noOpener.record(null)
        lastGestureDomActivations = domActivations
        lastGestureByAgent = byAgent
        lastGestureFromThisDesktop = fromThisDesktop
        let startedAt = observedAt
        if (kind === 'mouse' && input.type === 'mouseDown') {
          mousePresses.set(input.button, { at: startedAt, byAgent })
        } else if (kind === 'mouse' && input.type === 'mouseUp') {
          const press = mousePresses.get(input.button)
          mousePresses.delete(input.button)
          if (press?.byAgent === byAgent) {
            startedAt = press.at
          }
        }
        noteSessionInput(guest, input, observedAt, byAgent, startedAt, seq)
        onActivatingInput?.(byAgent)
      }
    }
    stopInput = onBrowserInputOfTypes(
      guest,
      ACTIVATING_MOUSE_TYPES,
      ACTIVATING_KEY_TYPES,
      ACTIVATING_OTHER_INPUT_TYPES,
      observeInput
    )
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
    const onDidNavigate = (): void => noOpener.reset()
    guest.on('ipc-message', onGuestIpcMessage)
    guest.on('did-navigate', onDidNavigate)
    const releaseInput = stopInput
    const releaseFramePointer = onFramePointer(guest, (type) => {
      observeInput('mouse', { type, x: 0, y: 0 })?.()
    })
    unsubscribe = () => {
      releaseInput()
      releaseFramePointer()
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
  const consumeWithin = (allowLatePopup: boolean): ObservedBrowserGuestPopupGesture | null => {
    const observedAt = lastGestureAt
    const systemBrowserChord = lastGestureSystemBrowserChord
    lastGestureAt = null
    lastGestureKind = null
    lastGestureSystemBrowserChord = false
    if (
      !unsubscribe ||
      observedAt === null ||
      lastGestureDomActivations !== (domActivationsByGuest.get(guest) ?? 0)
    ) {
      return null
    }
    const current = now()
    const fresh = isRecentBrowserGuestInput(observedAt, current)
    if (!fresh && (!allowLatePopup || !isRecentBrowserGuestPopupInput(observedAt, current))) {
      return null
    }
    return {
      byAgent: lastGestureByAgent,
      fromThisDesktop: lastGestureFromThisDesktop,
      systemBrowserChord: fresh ? systemBrowserChord : false,
      late: !fresh
    }
  }
  return {
    consume: () => {
      const consumed = consumeWithin(false)
      if (!consumed) {
        return null
      }
      const { late: _late, ...observed } = consumed
      return observed
    },
    consumeForPopup: () => consumeWithin(true),
    consumeNoOpenerNavigation: (request) => (unsubscribe ? noOpener.consume(request) : null),
    hasRestrictedSandbox: noOpener.hasRestrictedSandbox,
    dispose: () => {
      lastGestureAt = null
      lastGestureKind = null
      lastGestureSystemBrowserChord = false
      noOpener.reset()
      unsubscribe?.()
      unsubscribe = null
    }
  }
}
