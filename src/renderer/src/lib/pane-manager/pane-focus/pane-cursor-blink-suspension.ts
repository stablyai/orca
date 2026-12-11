import type { Terminal } from '@xterm/xterm'

export type CursorBlinkSuspensionReason = 'visibility' | 'chat-cover'

type DecPrivateModes = {
  cursorBlink?: boolean
  cursorStyle?: 'block' | 'underline' | 'bar'
}

type ParkedCursorBlinkState = {
  reasons: Set<CursorBlinkSuspensionReason>
  option: boolean
  decMode: boolean | undefined
  decModesRef: DecPrivateModes | undefined
  csiDisposable: { dispose(): void } | undefined
}

/** Retained hidden/covered WebGL panes can blink without a DOM blur, redrawing full rows. Track reasons so overlapping hides only resume once every hold clears, and intercept DECSCUSR while suspended so resets, steady commands, and blinking updates survive intact. */
const parkedCursorBlink = new WeakMap<Terminal, ParkedCursorBlinkState>()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isDecPrivateModes(value: unknown): value is DecPrivateModes {
  return (
    isRecord(value) &&
    (value.cursorBlink === undefined || typeof value.cursorBlink === 'boolean') &&
    (value.cursorStyle === undefined ||
      value.cursorStyle === 'block' ||
      value.cursorStyle === 'underline' ||
      value.cursorStyle === 'bar')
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

function applySuspendedDecscusr(
  terminal: Terminal,
  state: ParkedCursorBlinkState,
  params: (number | number[])[]
): boolean {
  const first = params.length === 0 ? 1 : params[0]
  const ps = typeof first === 'number' ? first : 0
  const decModes = getDecPrivateModes(terminal)
  state.decModesRef = decModes
  if (ps === 0) {
    state.decMode = undefined
    return false
  }
  const wantsBlink = ps % 2 === 1
  state.decMode = wantsBlink
  if (!wantsBlink || !decModes) {
    return false
  }
  if (ps === 1) {
    decModes.cursorStyle = 'block'
  } else if (ps === 3) {
    decModes.cursorStyle = 'underline'
  } else if (ps === 5) {
    decModes.cursorStyle = 'bar'
  }
  decModes.cursorBlink = false
  return true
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
      existing.decMode = true
      existing.decModesRef = decModes
      decModes.cursorBlink = false
      syncRendererCursorBlink(terminal)
    }
    return
  }
  const decModes = getDecPrivateModes(terminal)
  const option = terminal.options.cursorBlink === true
  const decMode = typeof decModes?.cursorBlink === 'boolean' ? decModes.cursorBlink : undefined
  const state: ParkedCursorBlinkState = {
    reasons: new Set([reason]),
    option,
    decMode,
    decModesRef: decModes,
    csiDisposable: undefined
  }
  if (typeof terminal.parser?.registerCsiHandler === 'function') {
    try {
      state.csiDisposable = terminal.parser.registerCsiHandler(
        { intermediates: ' ', final: 'q' },
        (params) => applySuspendedDecscusr(terminal, state, params)
      )
    } catch {
      // Disposed terminals can ignore CSI registration.
    }
  }
  parkedCursorBlink.set(terminal, state)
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
  state.csiDisposable?.dispose()
  const decModes = getDecPrivateModes(terminal)
  if (decModes && decModes === state.decModesRef && state.decMode !== undefined) {
    decModes.cursorBlink = state.decMode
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

export function isTerminalCursorBlinkSuspended(terminal: Terminal): boolean {
  return parkedCursorBlink.has(terminal)
}
