import type { Terminal } from '@xterm/xterm'
import { subscribeToTerminalUserInput } from '@/components/terminal-pane/input/terminal-user-input-signal'

export type CursorBlinkSuspensionReason = 'hidden' | 'idle'

export const DOM_CURSOR_BLINK_IDLE_MS = 10_000

type ParkedCursorBlink = {
  enabled: boolean
  decCursorBlink: boolean | undefined
  reasons: Set<CursorBlinkSuspensionReason>
}

/** Retained hidden WebGL panes and idle DOM panes park cursorBlink without losing the prior option or DEC override. */
const parkedCursorBlink = new WeakMap<Terminal, ParkedCursorBlink>()
const domBlinkIdleSyncByTerminal = new WeakMap<Terminal, () => void>()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function hasCore(terminal: Terminal): terminal is Terminal & { _core?: unknown } {
  return '_core' in terminal
}

function getDecPrivateModes(terminal: Terminal): Record<string, unknown> | undefined {
  if (!hasCore(terminal) || !isRecord(terminal._core)) {
    return undefined
  }
  const coreService: unknown = terminal._core.coreService ?? terminal._core._coreService
  if (!isRecord(coreService)) {
    return undefined
  }
  const modes: unknown = coreService.decPrivateModes
  return isRecord(modes) ? modes : undefined
}

function refreshCursorRow(terminal: Terminal): void {
  try {
    const row = terminal.buffer?.active?.cursorY
    if (typeof row === 'number' && typeof terminal.refresh === 'function') {
      terminal.refresh(row, row)
    }
  } catch {}
}

export function suspendTerminalCursorBlink(
  terminal: Terminal,
  reason: CursorBlinkSuspensionReason = 'hidden'
): void {
  const existing = parkedCursorBlink.get(terminal)
  if (existing) {
    existing.reasons.add(reason)
    return
  }
  const enabled = terminal.options.cursorBlink === true
  const dec = getDecPrivateModes(terminal)
  const decCursorBlink = typeof dec?.cursorBlink === 'boolean' ? dec.cursorBlink : undefined
  parkedCursorBlink.set(terminal, {
    enabled,
    decCursorBlink,
    reasons: new Set([reason])
  })
  if (dec && decCursorBlink === true) {
    dec.cursorBlink = false
  }
  terminal.options.cursorBlink = false
  if (!enabled && decCursorBlink === true) {
    refreshCursorRow(terminal)
  }
}

export function resumeTerminalCursorBlink(
  terminal: Terminal,
  reason: CursorBlinkSuspensionReason = 'hidden'
): void {
  const parked = parkedCursorBlink.get(terminal)
  if (!parked) {
    return
  }
  parked.reasons.delete(reason)
  if (parked.reasons.size > 0) {
    return
  }
  parkedCursorBlink.delete(terminal)
  const dec = getDecPrivateModes(terminal)
  if (dec && parked.decCursorBlink === true && dec.cursorBlink === false) {
    dec.cursorBlink = true
  }
  terminal.options.cursorBlink = parked.enabled
  if (!parked.enabled && parked.decCursorBlink === true) {
    refreshCursorRow(terminal)
  }
}

/** Apply settings to parked blink state while suspended; direct option writes would restart blink. */
export function setTerminalCursorBlinkOption(terminal: Terminal, enabled: boolean): void {
  const parked = parkedCursorBlink.get(terminal)
  if (parked) {
    parked.enabled = enabled
    return
  }
  terminal.options.cursorBlink = enabled
}

export function isTerminalCursorBlinkSuspended(
  terminal: Terminal,
  reason?: CursorBlinkSuspensionReason
): boolean {
  const parked = parkedCursorBlink.get(terminal)
  if (!parked) {
    return false
  }
  return reason === undefined ? true : parked.reasons.has(reason)
}

export function syncDomCursorBlinkIdleForRenderer(terminal: Terminal): void {
  domBlinkIdleSyncByTerminal.get(terminal)?.()
}

/** Park DOM-renderer cursor blink after 10 s without real typing; output never re-arms it. */
export function attachDomCursorBlinkIdleSuspension(
  pane: { terminal: Terminal; webglAddon: unknown },
  idleTimeoutMs = DOM_CURSOR_BLINK_IDLE_MS
): () => void {
  const { terminal } = pane
  const element = terminal.element
  if (!element) {
    return () => undefined
  }
  let disposed = false
  let idleTimer: ReturnType<typeof setTimeout> | null = null

  const clearTimer = (): void => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
  }

  const isFocused = (): boolean => {
    if (!element.isConnected) {
      return false
    }
    const active = element.ownerDocument?.activeElement
    return element.classList.contains('focus') || (active != null && element.contains(active))
  }

  const armTimer = (): void => {
    clearTimer()
    if (disposed || pane.webglAddon != null || !isFocused()) {
      return
    }
    idleTimer = setTimeout(() => {
      idleTimer = null
      if (!disposed && pane.webglAddon == null && isFocused()) {
        suspendTerminalCursorBlink(terminal, 'idle')
      }
    }, idleTimeoutMs)
  }

  const wakeAndRearm = (): void => {
    if (disposed) {
      return
    }
    if (pane.webglAddon != null) {
      clearTimer()
      resumeTerminalCursorBlink(terminal, 'idle')
      return
    }
    resumeTerminalCursorBlink(terminal, 'idle')
    armTimer()
  }

  // Defer past xterm's synchronous onUserInput -> onData path so option updates never delay PTY writes.
  const userInput = subscribeToTerminalUserInput(terminal, () => {
    queueMicrotask(wakeAndRearm)
  })
  if (userInput === null) {
    return () => undefined
  }

  const onFocusIn = (): void => {
    wakeAndRearm()
  }

  const onFocusOut = (event: FocusEvent): void => {
    if (event.relatedTarget instanceof Node && element.contains(event.relatedTarget)) {
      return
    }
    clearTimer()
  }

  const syncForRenderer = (): void => {
    if (disposed) {
      return
    }
    if (pane.webglAddon != null) {
      clearTimer()
      resumeTerminalCursorBlink(terminal, 'idle')
      return
    }
    if (isFocused()) {
      armTimer()
    }
  }

  domBlinkIdleSyncByTerminal.set(terminal, syncForRenderer)
  element.addEventListener('focusin', onFocusIn)
  element.addEventListener('focusout', onFocusOut)
  if (pane.webglAddon == null && isFocused()) {
    armTimer()
  }

  return () => {
    disposed = true
    clearTimer()
    domBlinkIdleSyncByTerminal.delete(terminal)
    userInput.dispose()
    element.removeEventListener('focusin', onFocusIn)
    element.removeEventListener('focusout', onFocusOut)
    resumeTerminalCursorBlink(terminal, 'idle')
  }
}
