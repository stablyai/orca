import { webviewRegistry } from '@/lib/browser/guest/webview-registry'
import { BROWSER_GUEST_COMPOSITION_CHANNEL } from '#shared/browser/guest-lifecycle/browser-guest-events'
import { findBrowserClientPageWebview } from '../client-pages/browser-client-page-renderer-installation'

// Main brackets agent guest input; restore the user’s element afterward because guest/CDP focus would otherwise retain their keyboard.

// Why: the input's own focus move can reach this renderer just after the end message.
const LATE_FOCUS_RECHECK_MS = 50
// Why: an end message lost with a crashed main-side command must not pin the shared state.
const ABANDONED_GUARD_MS = 30_000
// Why: a removed or crashed frame can lose its last report, and then it cannot answer either.
const COMPOSITION_ANSWER_MS = 2_000

const releasesByToken = new Map<string, () => void>()
// Refuse agent presses and guest focus moves during composition; either ends the user's unfinished text.
let composingElement: EventTarget | null = null
// The frame that reported it, when the composition is inside a webview.
let composingFrame: { webview: Electron.WebviewTag; id: [number, number] } | null = null
let unansweredFrame: ReturnType<typeof setTimeout> | undefined
// Overlapping guards share the first user element; later activeElement values may belong to agent-focused guests.
let inFlight = 0
let userElement: Element | null = null
// The guarded guests and the user's element: the only places agent input sends focus.
const agentFocusTargets = new Set<EventTarget>()

function settle(): void {
  inFlight -= 1
  if (inFlight === 0) {
    userElement = null
    agentFocusTargets.clear()
  }
}

/** Agent input bounces window blur/focus through its guest while a guard is open; the user did not leave the window. */
export function isAgentInputMovingFocus(): boolean {
  return inFlight > 0
}

export function isAgentInputFocusTarget(target: EventTarget | null): boolean {
  return target !== null && agentFocusTargets.has(target)
}

function isUserComposing(): boolean {
  return composingElement !== null && composingElement === document.activeElement
}

function setComposing(element: EventTarget | null, frame: typeof composingFrame = null): void {
  clearTimeout(unansweredFrame)
  unansweredFrame = undefined
  composingElement = element
  composingFrame = frame
}

async function askComposingFrame(): Promise<void> {
  if (!composingFrame || unansweredFrame !== undefined) {
    return
  }
  unansweredFrame = setTimeout(() => setComposing(null), COMPOSITION_ANSWER_MS)
  try {
    await composingFrame.webview.sendToFrame(composingFrame.id, BROWSER_GUEST_COMPOSITION_CHANNEL)
  } catch {
    // The guest is gone; the timer ends its composition.
  }
}

function isGuestCompositionReport(
  event: Event
): event is Electron.IpcMessageEvent & { target: Electron.WebviewTag } {
  return 'channel' in event && event.channel === BROWSER_GUEST_COMPOSITION_CHANNEL
}

/** Tracks the window's open IME composition, by the terminal tracker's rules; returns the unsubscribe. */
export function watchUserComposition(): () => void {
  if (typeof document === 'undefined') {
    return () => {}
  }
  const onStart = (event: Event): void => {
    setComposing(event.target)
  }
  // Nonempty updates can begin composition without start; Sogou/fcitx empty updates do not end an open candidate popup.
  const onUpdate = (event: Event): void => {
    if (event instanceof CompositionEvent && event.data !== '') {
      setComposing(event.target)
    }
  }
  const onEnd = (): void => {
    setComposing(null)
  }
  // Non-composing input clears missed endings; composition-owned Cangjie Backspace must keep the guard active.
  const onInput = (event: Event): void => {
    if (!(event instanceof InputEvent && event.isComposing)) {
      setComposing(null)
    }
  }
  // Composition events inside a webview never reach this document; its preload reports them.
  const onGuestMessage = (event: Event): void => {
    if (!isGuestCompositionReport(event)) {
      return
    }
    const { target: webview, frameId: id } = event
    const [composing, isAnswer] = event.args
    const sameWebview = composingElement === webview
    const sameFrame = sameWebview && composingFrame?.id.join() === id.join()
    // A late message must not replace a composition the user has since begun elsewhere.
    if (composing && (sameFrame || (sameWebview && !isAnswer) || !isUserComposing())) {
      setComposing(webview, { webview, id })
    } else if (!composing && sameFrame) {
      setComposing(null)
    }
  }
  const listeners: [string, (event: Event) => void][] = [
    ['compositionstart', onStart],
    ['compositionupdate', onUpdate],
    ['compositionend', onEnd],
    ['input', onInput],
    ['ipc-message', onGuestMessage]
  ]
  for (const [type, listener] of listeners) {
    document.addEventListener(type, listener, true)
  }
  return () => {
    for (const [type, listener] of listeners) {
      document.removeEventListener(type, listener, true)
    }
    setComposing(null)
  }
}

/** Refuses the input while the user composes; otherwise holds their focus until the input ends. */
export function beginAgentInputFocusGuard(
  browserPageId: string,
  token: string
): 'ready' | 'composing' {
  if (isUserComposing()) {
    void askComposingFrame()
    return 'composing'
  }
  guardUserFocus(browserPageId, token)
  return 'ready'
}

function guardUserFocus(browserPageId: string, token: string): void {
  const webview = webviewRegistry.get(browserPageId) ?? findBrowserClientPageWebview(browserPageId)
  if (!webview) {
    return
  }
  if (inFlight === 0) {
    // Why: a user already typing in this page keeps it; the input lands where they are.
    if (document.activeElement === webview) {
      return
    }
    userElement = document.activeElement
    if (userElement) {
      agentFocusTargets.add(userElement)
    }
  }
  inFlight += 1
  agentFocusTargets.add(webview)
  const previous = userElement
  const restore = (): void => {
    if (document.activeElement !== webview) {
      return
    }
    if (previous instanceof HTMLElement && previous !== document.body && previous.isConnected) {
      previous.focus({ preventScroll: true })
    } else {
      webview.blur()
    }
  }
  const abandoned = setTimeout(() => endAgentInputFocusGuard(token), ABANDONED_GUARD_MS)
  releasesByToken.set(token, () => {
    clearTimeout(abandoned)
    restore()
    setTimeout(() => {
      restore()
      settle()
    }, LATE_FOCUS_RECHECK_MS)
  })
}

export function endAgentInputFocusGuard(token: string): void {
  const release = releasesByToken.get(token)
  releasesByToken.delete(token)
  release?.()
}

export function clearAgentInputFocusGuards(): void {
  for (const release of releasesByToken.values()) {
    release()
  }
  releasesByToken.clear()
}
