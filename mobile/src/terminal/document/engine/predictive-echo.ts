import type {
  PredictiveEchoMode,
  PredictiveEchoOverlayState,
  PredictiveEchoStyle,
  TerminalGridSnapshot
} from '../../../../../src/shared/terminal/predictive-echo/contracts'
import { PredictiveEchoEngine } from '../../../../../src/shared/terminal/predictive-echo/engine'
import {
  DEFAULT_PREDICTIVE_ECHO_MODE,
  DEFAULT_PREDICTIVE_ECHO_STYLE,
  parsePredictiveEchoMode,
  parsePredictiveEchoStyle
} from '../../../../../src/shared/terminal/predictive-echo/settings'
import type { TerminalDocumentScope } from '../document-scope'
import type { TerminalDocumentTerminal } from '../document-terminal-shape'
import {
  createDocumentPredictiveEchoOverlay,
  type DocumentPredictiveEchoOverlay
} from './predictive-echo-overlay'
import { createDocumentGridSnapshot } from './predictive-echo-snapshot'

type Runtime = {
  engine: PredictiveEchoEngine
  term: TerminalDocumentTerminal
  snapshot: TerminalGridSnapshot
  overlay: DocumentPredictiveEchoOverlay | null
  expiryTimer: ReturnType<typeof setTimeout> | null
  armedDeadlineAt: number | null
}

type ScopeState = {
  mode: PredictiveEchoMode
  style: PredictiveEchoStyle
  runtime: Runtime | null
}

const scopeStates = new WeakMap<TerminalDocumentScope, ScopeState>()
const initReplayingScopes = new WeakSet<TerminalDocumentScope>()

export function setDocumentPredictiveInitReplaying(
  scope: TerminalDocumentScope,
  replaying: boolean
): void {
  if (replaying) {
    initReplayingScopes.add(scope)
    stopDocumentPredictiveEcho(scope)
  } else {
    initReplayingScopes.delete(scope)
  }
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()
}

function clearTimer(rt: Runtime): void {
  if (rt.expiryTimer !== null) {
    clearTimeout(rt.expiryTimer)
    rt.expiryTimer = null
  }
  rt.armedDeadlineAt = null
}

function syncTimer(scope: TerminalDocumentScope, rt: Runtime): void {
  const next = rt.engine.getNextDeadlineAt()
  if (next === null) {
    clearTimer(rt)
    return
  }
  if (rt.armedDeadlineAt === next && rt.expiryTimer !== null) {
    return
  }
  clearTimer(rt)
  rt.armedDeadlineAt = next
  rt.expiryTimer = setTimeout(
    function () {
      rt.expiryTimer = null
      rt.armedDeadlineAt = null
      if (scopeStates.get(scope)?.runtime === rt) {
        applyOverlay(scope, rt, rt.engine.expireStale(nowMs(), rt.snapshot))
      }
    },
    Math.max(1, Math.ceil(next - nowMs()))
  )
}

function applyOverlay(
  scope: TerminalDocumentScope,
  rt: Runtime,
  state: PredictiveEchoOverlayState
): void {
  if (state.visible && !rt.overlay) {
    rt.overlay = createDocumentPredictiveEchoOverlay(scope)
  }
  rt.overlay?.render(state)
  syncTimer(scope, rt)
}

export function applyDocumentPredictiveEchoSettings(
  scope: TerminalDocumentScope,
  rawMode: unknown,
  rawStyle: unknown
): void {
  let state = scopeStates.get(scope)
  if (!state) {
    state = {
      mode: DEFAULT_PREDICTIVE_ECHO_MODE,
      style: DEFAULT_PREDICTIVE_ECHO_STYLE,
      runtime: null
    }
    scopeStates.set(scope, state)
  }
  state.mode = parsePredictiveEchoMode(rawMode) ?? state.mode
  state.style = parsePredictiveEchoStyle(rawStyle) ?? state.style
  if (state.mode === 'off') {
    stopDocumentPredictiveEcho(scope)
    return
  }
  const rt = state.runtime
  if (rt) {
    applyOverlay(scope, rt, rt.engine.setMode(state.mode))
    applyOverlay(scope, rt, rt.engine.setStyle(state.style))
  }
}

export function handleDocumentPredictiveInput(
  scope: TerminalDocumentScope,
  data: string,
  inputSeq?: number
): void {
  const state = scopeStates.get(scope)
  if (!state || state.mode === 'off' || typeof data !== 'string' || data.length === 0) {
    return
  }
  if (
    !scope.ready ||
    !scope.interactionActive ||
    scope.selMode === 'select' ||
    !scope.term ||
    scope.pendingTerm !== null ||
    initReplayingScopes.has(scope)
  ) {
    resetDocumentPredictiveEcho(scope)
    return
  }
  let rt = state.runtime
  if (!rt || rt.term !== scope.term) {
    stopDocumentPredictiveEcho(scope)
    rt = {
      engine: new PredictiveEchoEngine({ mode: state.mode, style: state.style }),
      term: scope.term,
      snapshot: createDocumentGridSnapshot(scope.term),
      overlay: null,
      expiryTimer: null,
      armedDeadlineAt: null
    }
    state.runtime = rt
  }
  applyOverlay(scope, rt, rt.engine.onUserInput({ data, now: nowMs(), inputSeq }, rt.snapshot))
}

export function handleDocumentPredictiveAck(scope: TerminalDocumentScope, seq: number): void {
  const rt = scopeStates.get(scope)?.runtime
  if (rt?.engine.hasPendingPredictions()) {
    applyOverlay(scope, rt, rt.engine.noteInputAck(seq, nowMs()))
  }
}

export function reconcileDocumentPredictiveEcho(scope: TerminalDocumentScope): void {
  const rt = scopeStates.get(scope)?.runtime
  if (!rt?.engine.hasPendingPredictions()) {
    return
  }
  if (scope.term !== rt.term) {
    stopDocumentPredictiveEcho(scope)
    return
  }
  if (!scope.term.modes?.synchronizedOutputMode) {
    applyOverlay(scope, rt, rt.engine.reconcile(rt.snapshot, nowMs()))
  }
}

export function handleDocumentPredictiveScroll(scope: TerminalDocumentScope): void {
  const rt = scopeStates.get(scope)?.runtime
  if (rt?.engine.hasPendingPredictions()) {
    applyOverlay(scope, rt, rt.engine.expireStale(nowMs(), rt.snapshot))
  }
}

export function resetDocumentPredictiveEcho(scope: TerminalDocumentScope): void {
  const rt = scopeStates.get(scope)?.runtime
  if (!rt) {
    return
  }
  clearTimer(rt)
  const next = rt.engine.reset()
  rt.overlay?.render(next)
  rt.overlay?.hide()
}

export function stopDocumentPredictiveEcho(scope: TerminalDocumentScope): void {
  const state = scopeStates.get(scope)
  const rt = state?.runtime
  if (!state || !rt) {
    return
  }
  clearTimer(rt)
  rt.overlay?.dispose()
  rt.overlay = null
  state.runtime = null
}
