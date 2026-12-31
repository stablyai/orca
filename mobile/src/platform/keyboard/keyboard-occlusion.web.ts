import { useSyncExternalStore } from 'react'
import { hostOs } from '../host-os.web'
import { isTextField } from './keyboard-persisting-taps'

const IOS_KEYBOARD_MOTION_MS = 250
// Told this close to the end, the keyboard is all but there, and what follows it hurries after it.
const CATCH_UP_MS = 120
// A keyboard the app has not reported gone by then is still up.
const CLOSING_LIMIT_MS = 1000

export type KeyboardMotion = { ms: number; passedMs: number; startedAt?: number }

export type ShellKeyboardSource = {
  read: () => number
  /** How long the keyboard takes to reach `read`; undefined from apps that do not say. */
  motionMs: () => number | undefined
  /** All of that move on the phone's clock; undefined where only the time left is known. */
  move: () => { startedAt: number; ms: number } | undefined
  subscribe: (listener: (height: number) => void) => () => void
}

let shellKeyboard: ShellKeyboardSource | null = null
type Closing = { startedAt: number; ms: number; limit: ReturnType<typeof setTimeout> }
let closing: Closing | null = null
const closingListeners = new Set<(height: number) => void>()

const shellHeight = (): number => (closing === null ? (shellKeyboard?.read() ?? 0) : 0)
const tellClosing = (): void => closingListeners.forEach((listener) => listener(shellHeight()))

function stopClosing(): void {
  if (closing !== null) {
    clearTimeout(closing.limit)
    closing = null
    document.removeEventListener('focusin', keepOpenForField)
  }
}

function keepOpen(): void {
  stopClosing()
  tellClosing()
}

function keepOpenForField(event: FocusEvent): void {
  if (event.target instanceof Element && isTextField(event.target)) {
    keepOpen()
  }
}

// A frame may hold a field of its own.
const typesElsewhere = ({ activeElement }: Document): boolean =>
  isTextField(activeElement) || activeElement instanceof HTMLIFrameElement

/** Android closes the keyboard once no field has the focus, and the app can hear of it after the keys have gone. */
function closeWithoutField(): void {
  const move = shellKeyboard?.move()
  if (move === undefined || shellHeight() === 0 || typesElsewhere(document)) {
    return
  }
  const limit = setTimeout(keepOpen, CLOSING_LIMIT_MS)
  closing = { startedAt: Date.now(), ms: move.ms, limit }
  document.addEventListener('focusin', keepOpenForField)
  tellClosing()
}

function onFocusOut(event: FocusEvent): void {
  if (event.target instanceof Element && isTextField(event.target)) {
    // Once the focus has settled: it may be on its way to another field, or back to this one.
    setTimeout(closeWithoutField, 0)
  }
}

// Shell WebViews zero IME insets, so visualViewport does not move; use the shell’s reported height.
export function publishShellKeyboardSource(source: ShellKeyboardSource | null): void {
  shellKeyboard = source
  // First of its listeners, so the rest read what the app says.
  source?.subscribe(stopClosing)
  document.removeEventListener('focusout', onFocusOut)
  if (source !== null && hostOs() === 'android') {
    document.addEventListener('focusout', onFocusOut)
  }
}

// RN Web keyboard events are stubs; measure the visual viewport outside the shell, including offsetTop for scrolling.
// Reject zoom geometry because it cannot distinguish keyboard from pinch; 16px inputs avoid focus zoom while preserving accessible pinch zoom. Missing scale means 1 on older WebViews.
function occlusion(viewport: VisualViewport): number | null {
  if ((viewport.scale ?? 1) !== 1) {
    return null
  }
  return Math.max(0, window.innerHeight - (viewport.height + viewport.offsetTop))
}

function visualViewport(): VisualViewport | undefined {
  return window.visualViewport ?? undefined
}

/** How long what follows the keyboard takes, and how much of that has passed. What is `riding` a move already goes on from where it is. */
export function keyboardMotion(riding?: KeyboardMotion): KeyboardMotion {
  if (shellKeyboard === null) {
    return { ms: 0, passedMs: 0 }
  }
  const move = closing ?? shellKeyboard.move()
  if (move === undefined) {
    // Where the app does not say, iOS always takes the same time, and Android lands at once.
    const ms = shellKeyboard.motionMs() ?? (hostOs() === 'ios' ? IOS_KEYBOARD_MOTION_MS : 0)
    return { ms, passedMs: 0 }
  }
  const { startedAt } = move
  const passedMs = Math.max(0, Date.now() - startedAt)
  const left = move.ms - passedMs
  if (left < CATCH_UP_MS) {
    return { ms: Math.min(move.ms, CATCH_UP_MS), passedMs: 0, startedAt }
  }
  return riding?.startedAt === startedAt
    ? { ms: left, passedMs: 0, startedAt }
    : { ms: move.ms, passedMs, startedAt }
}

export function keyboardMotionMs(): number {
  const { ms, passedMs } = keyboardMotion()
  return ms - passedMs
}

export function subscribeSoftKeyboard(
  onShow: (height: number, duration: number) => void,
  onHide: (duration: number) => void
): () => void {
  let open = currentSoftKeyboardHeight() > 0
  const read = (height: number): void => {
    if (height > 0) {
      open = true
      onShow(height, keyboardMotionMs())
    } else if (open) {
      open = false
      onHide(keyboardMotionMs())
    }
  }
  if (shellKeyboard !== null) {
    const stop = shellKeyboard.subscribe(read)
    closingListeners.add(read)
    return () => {
      stop()
      closingListeners.delete(read)
    }
  }
  const viewport = visualViewport()
  if (viewport === undefined) {
    return () => {}
  }
  const measure = (): void => read(occlusion(viewport) ?? 0)
  viewport.addEventListener('resize', measure)
  viewport.addEventListener('scroll', measure)

  return () => {
    viewport.removeEventListener('resize', measure)
    viewport.removeEventListener('scroll', measure)
  }
}

// Seed late subscribers: an already-open keyboard sends no new show event.
export function currentSoftKeyboardHeight(): number {
  return measuredSoftKeyboardHeight() ?? 0
}

// Null when the page cannot measure the keyboard, so callers keep their keyboard-agnostic behavior instead of reading "none".
export function measuredSoftKeyboardHeight(): number | null {
  if (shellKeyboard !== null) {
    return shellHeight()
  }
  const viewport = visualViewport()
  return viewport === undefined ? null : occlusion(viewport)
}

function subscribeKeyboardHeight(onChange: () => void): () => void {
  return subscribeSoftKeyboard(onChange, onChange)
}

// Read on first render too, so a view that mounts under an open keyboard paints in place.
export function useKeyboardOcclusion(): number {
  return useSyncExternalStore(subscribeKeyboardHeight, currentSoftKeyboardHeight)
}
