import type { Terminal } from '@xterm/xterm'

export type CursorBlinkSuspensionReason = 'visibility' | 'chat-cover'

type DecPrivateModes = {
  cursorBlink?: boolean
}

type ParkedCursorBlinkState = {
  reasons: Set<CursorBlinkSuspensionReason>
  option: boolean
  hadDecModeOverride: boolean
}

/** Retained hidden/covered WebGL panes can blink without a DOM blur, redrawing full rows. Track reasons so overlapping hides only resume once every hold clears, and honor DECSCUSR overrides without clobbering resets emitted while hidden. */
const parkedCursorBlink = new WeakMap<Terminal, ParkedCursorBlinkState>()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isDecPrivateModes(value: unknown): value is DecPrivateModes {
  return (
    isRecord(value) && (value.cursorBlink === undefined || typeof value.cursorBlink === 'boolean')
  )
}

function getDecPrivateModes(terminal: unknown): DecPrivateModes | undefined {
  if (!isRecord(terminal) || !isRecord(terminal._core)) {
    return undefined
  }
  const core = terminal._core
  const coreService = isRecord(core.coreService)
    ? core.coreService
    : isRecord(core._coreService)
      ? core._coreService
      : undefined
  if (!coreService || !isDecPrivateModes(coreService.decPrivateModes)) {
    return undefined
  }
  return coreService.decPrivateModes
}

function syncRendererCursorBlink(terminal: unknown): void {
  if (
    !isRecord(terminal) ||
    !isRecord(terminal._core) ||
    !isRecord(terminal._core._renderService)
  ) {
    return
  }
  const holder = terminal._core._renderService._renderer
  if (!isRecord(holder)) {
    return
  }
  try {
    if (typeof holder._updateCursorBlink === 'function') {
      holder._updateCursorBlink()
      return
    }
    if (isRecord(holder.value) && typeof holder.value._updateCursorBlink === 'function') {
      holder.value._updateCursorBlink()
    }
  } catch {
    // Renderer may be mid-dispose while toggling blink suspension.
  }
}

export function suspendTerminalCursorBlink(
  terminal: Terminal,
  reason: CursorBlinkSuspensionReason = 'visibility'
): void {
  const existing = parkedCursorBlink.get(terminal)
  if (existing) {
    existing.reasons.add(reason)
    const decModes = getDecPrivateModes(terminal)
    if (decModes?.cursorBlink === true) {
      existing.hadDecModeOverride = true
      decModes.cursorBlink = false
      syncRendererCursorBlink(terminal)
    }
    return
  }
  const decModes = getDecPrivateModes(terminal)
  const option = terminal.options.cursorBlink === true
  const decMode = typeof decModes?.cursorBlink === 'boolean' ? decModes.cursorBlink : undefined
  parkedCursorBlink.set(terminal, {
    reasons: new Set([reason]),
    option,
    hadDecModeOverride: decMode === true
  })
  if (decModes && decMode === true) {
    decModes.cursorBlink = false
  }
  if (option) {
    terminal.options.cursorBlink = false
  } else if (decMode === true) {
    // options.cursorBlink did not change, so xterm's onOptionChange will not fire.
    syncRendererCursorBlink(terminal)
  }
}

export function resumeTerminalCursorBlink(
  terminal: Terminal,
  reason: CursorBlinkSuspensionReason = 'visibility'
): void {
  const state = parkedCursorBlink.get(terminal)
  if (!state) {
    return
  }
  state.reasons.delete(reason)
  if (state.reasons.size > 0) {
    return
  }
  parkedCursorBlink.delete(terminal)
  const decModes = getDecPrivateModes(terminal)
  // Only restore DECSCUSR blink if it still holds our forced false; CSI 0 SP q resets to undefined while hidden.
  if (decModes && state.hadDecModeOverride && decModes.cursorBlink === false) {
    decModes.cursorBlink = true
  }
  terminal.options.cursorBlink = state.option
  if (!state.option && decModes?.cursorBlink === true) {
    syncRendererCursorBlink(terminal)
  }
}

/** Apply settings to parked blink state while hidden; direct option writes would restart the redraw timer. */
export function setTerminalCursorBlinkOption(terminal: Terminal, enabled: boolean): void {
  const state = parkedCursorBlink.get(terminal)
  if (state) {
    state.option = enabled
    return
  }
  terminal.options.cursorBlink = enabled
}

export function isTerminalCursorBlinkSuspended(
  terminal: Terminal,
  reason?: CursorBlinkSuspensionReason
): boolean {
  const state = parkedCursorBlink.get(terminal)
  if (!state) {
    return false
  }
  return reason === undefined ? true : state.reasons.has(reason)
}
