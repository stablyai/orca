import type { TerminalDocumentScope } from '../document-scope'
import { cancelDocumentFrame, scheduleDocumentFrame } from '../document-frame-registry'
import { C1_CSI, ESC } from '../surface-input/escape-introducers'
import { resetKeyboardAvoidanceMetrics } from '../viewport/keyboard-avoidance-metrics'

// Force Claude’s status dot to text presentation on iOS WebKit.
const CLAUDE_STATUS_DOT = '\u23fa'

const TEXT_PRESENTATION_SELECTOR = '\ufe0e'

const EMOJI_PRESENTATION_SELECTOR = '\ufe0f'

// Use a literal to keep module evaluation inert; replace does not retain lastIndex across document calls.
const CLAUDE_STATUS_DOT_PATTERN = /\u23fa[\ufe0e\ufe0f]*/g

const PRIVATE_MODE_SCAN_TAIL_LIMIT = 4096

// xterm yields to input and paint only between writes, so bound each one.
const TERMINAL_WRITE_SLICE_UNITS = 16 * 1024

// Yield live bursts to the next frame once a frame's parse budget is spent so touch/paint stays smooth.
const TERMINAL_WRITE_FRAME_BUDGET_MS = 8

// Bound rAF yields so backgrounded or non-drawing WebViews never stall output draining.
const TERMINAL_WRITE_YIELD_FALLBACK_MS = 50

function nowMs() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()
}

type WriteQueueRuntime = {
  offset: number
  frameStart: number | null
  yieldToken: number
  yieldFrameId: number | null
  yieldTimer: ReturnType<typeof setTimeout> | null
}

const writeQueueRuntime = new WeakMap<TerminalDocumentScope, WriteQueueRuntime>()

function queueRuntimeOf(scope: TerminalDocumentScope): WriteQueueRuntime {
  let runtime = writeQueueRuntime.get(scope)
  if (!runtime) {
    runtime = { offset: 0, frameStart: null, yieldToken: 0, yieldFrameId: null, yieldTimer: null }
    writeQueueRuntime.set(scope, runtime)
  }
  return runtime
}

function clearPendingYield(scope: TerminalDocumentScope, runtime: WriteQueueRuntime): boolean {
  let hadPending = false
  if (runtime.yieldFrameId !== null) {
    cancelDocumentFrame(scope, runtime.yieldFrameId)
    runtime.yieldFrameId = null
    hadPending = true
  }
  if (runtime.yieldTimer !== null) {
    clearTimeout(runtime.yieldTimer)
    runtime.yieldTimer = null
    hadPending = true
  }
  if (hadPending) {
    runtime.yieldToken += 1
  }
  return hadPending
}

export function resetWriteQueue(scope: TerminalDocumentScope) {
  const runtime = writeQueueRuntime.get(scope)
  if (runtime) {
    if (clearPendingYield(scope, runtime)) {
      scope.writesDraining = false
    }
    runtime.offset = 0
    runtime.frameStart = null
  }
  scope.linkReplay = undefined
  scope.writeQueue = []
  scope.writeQueueHead = 0
}

export function isStatusDotPresentationSelector(value: string) {
  return value === TEXT_PRESENTATION_SELECTOR || value === EMOJI_PRESENTATION_SELECTOR
}

export function endsWithStatusDotPresentationSequence(data: string) {
  let i = data.length - 1
  while (i >= 0 && isStatusDotPresentationSelector(data.charAt(i))) {
    i--
  }
  return i >= 0 && data.charAt(i) === CLAUDE_STATUS_DOT
}

export function normalizeStatusDotPresentation(scope: TerminalDocumentScope, data: string) {
  if (typeof data !== 'string' || data.length === 0) {
    return data
  }
  if (!scope.statusDotPendingSelector && !data.includes(CLAUDE_STATUS_DOT)) {
    return data
  }
  if (scope.statusDotPendingSelector) {
    scope.statusDotPendingSelector = false
    let strippedPendingSelectors = false
    while (data.length > 0 && isStatusDotPresentationSelector(data.charAt(0))) {
      data = data.slice(1)
    }
    strippedPendingSelectors = data.length === 0
    if (strippedPendingSelectors) {
      scope.statusDotPendingSelector = true
      return ''
    }
  }
  const normalized = data.replace(
    CLAUDE_STATUS_DOT_PATTERN,
    CLAUDE_STATUS_DOT + TEXT_PRESENTATION_SELECTOR
  )
  scope.statusDotPendingSelector = endsWithStatusDotPresentationSequence(data)
  return normalized
}

export function enqueueWrite(scope: TerminalDocumentScope, data: string) {
  const normalized = normalizeStatusDotPresentation(scope, data)
  scope.writeQueue.push(normalized)
  return normalized
}

export function enqueueWriteBoundary(scope: TerminalDocumentScope, callback: () => void) {
  scope.writeQueue.push(callback)
}

// Clear discards pending output but must keep the host's grid and scrollback changes in order.
export function enqueueReplayUpdate(
  scope: TerminalDocumentScope,
  pending: Set<() => void>,
  apply: () => void
) {
  pending.add(apply)
  enqueueWriteBoundary(scope, () => {
    pending.delete(apply)
    if (pending.size === 0) {
      scope.linkReplay = undefined
    }
    // Let init report ready first when no later output needs this grid yet.
    if (scope.writeQueueHead === scope.writeQueue.length) {
      const generation = scope.terminalGeneration
      scope.afterDrainCallbacks.push(() => {
        if (generation === scope.terminalGeneration) {
          apply()
        }
      })
    } else {
      apply()
    }
  })
}

// Runs once xterm has parsed every write queued so far; a reset or new generation discards it.
export function afterQueuedWrites(scope: TerminalDocumentScope, callback: () => void) {
  enqueueWriteBoundary(scope, callback)
  pumpWrites(scope, scope.terminalGeneration)
}

export function nextQueuedWrite(scope: TerminalDocumentScope) {
  if (scope.writeQueueHead >= scope.writeQueue.length) {
    resetWriteQueue(scope)
    return undefined
  }
  const next = scope.writeQueue[scope.writeQueueHead]
  scope.writeQueue[scope.writeQueueHead] = undefined
  scope.writeQueueHead++
  // Compact consumed slots to retain constant-time draining without holding parsed chunks.
  if (scope.writeQueueHead > 128 && scope.writeQueueHead * 2 > scope.writeQueue.length) {
    scope.writeQueue = scope.writeQueue.slice(scope.writeQueueHead)
    scope.writeQueueHead = 0
  }
  return next
}

export function disposeTermObservers(scope: TerminalDocumentScope) {
  resetKeyboardAvoidanceMetrics(scope)
  const disposables = scope.termObserverDisposables
  scope.termObserverDisposables = []
  for (let i = 0; i < disposables.length; i++) {
    try {
      // oxlint-disable-next-line no-unused-expressions -- the guard is the call's own condition; the document's text is pinned token for token
      disposables[i] && disposables[i].dispose && disposables[i].dispose!()
    } catch {}
  }
}

export function extractMouseModeScanTail(input: string) {
  const start = Math.max(input.lastIndexOf(ESC), input.lastIndexOf(C1_CSI))
  if (start === -1) {
    return ''
  }
  const tail = input.slice(start)
  // Carry split combined DECSET state across PTY/SSH chunks, bounded beyond normal mode-list lengths.
  if (tail.length > PRIVATE_MODE_SCAN_TAIL_LIMIT) {
    return ''
  }
  if (tail === ESC || tail === ESC + '[' || tail === C1_CSI) {
    return tail
  }
  if (tail.indexOf(ESC + '[?') === 0) {
    return /^[0-9;]*$/.test(tail.slice(3)) ? tail : ''
  }
  if (tail.indexOf(C1_CSI + '?') === 0) {
    return /^[0-9;]*$/.test(tail.slice(2)) ? tail : ''
  }
  return ''
}

// Join queued strings up to a slice and split longer ones without O(N^2) tail copies; a boundary callback ends the slice.
function nextWriteSlice(scope: TerminalDocumentScope) {
  const runtime = queueRuntimeOf(scope)
  const head = scope.writeQueue[scope.writeQueueHead]
  if (typeof head === 'string' && head.length - runtime.offset > TERMINAL_WRITE_SLICE_UNITS) {
    // xterm's decoder and parser carry split surrogates and escape sequences across writes.
    const start = runtime.offset
    runtime.offset = start + TERMINAL_WRITE_SLICE_UNITS
    return head.slice(start, runtime.offset)
  }
  const offset = runtime.offset
  runtime.offset = 0
  const next = nextQueuedWrite(scope)
  if (typeof next !== 'string') {
    return next
  }
  let slice = offset > 0 ? next.slice(offset) : next
  let following = scope.writeQueue[scope.writeQueueHead]
  while (
    typeof following === 'string' &&
    slice.length + following.length <= TERMINAL_WRITE_SLICE_UNITS
  ) {
    slice += following
    nextQueuedWrite(scope)
    following = scope.writeQueue[scope.writeQueueHead]
  }
  return slice
}

function shouldYieldLiveWritePump(scope: TerminalDocumentScope, runtime: WriteQueueRuntime) {
  // Never yield hidden initial/replacement replay before init commits; only pace live visible output.
  if (
    runtime.frameStart === null ||
    scope.pendingTerm !== null ||
    scope.surface?.style.visibility === 'hidden'
  ) {
    return false
  }
  if (
    typeof document === 'undefined' ||
    document.visibilityState !== 'visible' ||
    typeof requestAnimationFrame !== 'function'
  ) {
    return false
  }
  return nowMs() - runtime.frameStart >= TERMINAL_WRITE_FRAME_BUDGET_MS
}

export function pumpWrites(scope: TerminalDocumentScope, gen: number): void {
  if (!scope.ready || !scope.term || scope.writesDraining || gen !== scope.terminalGeneration) {
    return
  }
  const runtime = queueRuntimeOf(scope)
  const head = scope.writeQueue[scope.writeQueueHead]
  if (typeof head === 'string' && shouldYieldLiveWritePump(scope, runtime)) {
    const token = ++runtime.yieldToken
    const resume = () => {
      if (runtime.yieldToken !== token || gen !== scope.terminalGeneration) {
        return
      }
      clearPendingYield(scope, runtime)
      scope.writesDraining = false
      runtime.frameStart = null
      pumpWrites(scope, gen)
    }
    const frameId = scheduleDocumentFrame(scope, resume)
    if (frameId !== -1) {
      scope.writesDraining = true
      runtime.yieldFrameId = frameId
      runtime.yieldTimer = setTimeout(resume, TERMINAL_WRITE_YIELD_FALLBACK_MS)
      return
    }
  }
  const next = nextWriteSlice(scope)
  if (typeof next !== 'string') {
    if (typeof next === 'function') {
      return (next(), pumpWrites(scope, gen))
    }
    runtime.frameStart = null
    const callbacks = scope.afterDrainCallbacks
    scope.afterDrainCallbacks = []
    for (let i = 0; i < callbacks.length; i++) {
      callbacks[i]()
    }
    return
  }
  if (runtime.frameStart === null) {
    runtime.frameStart = nowMs()
  }
  scope.writesDraining = true
  // xterm parses writes asynchronously; wait for replayed attributes before resizing rows.
  if (scope.linkReplay) {
    scope.linkReplay.submitted += next.length
  }
  scope.term.write(next, function () {
    if (gen !== scope.terminalGeneration) {
      return
    }
    scope.writesDraining = false
    pumpWrites(scope, gen)
  })
}

export function afterWritesDrained(scope: TerminalDocumentScope, callback: () => void) {
  scope.afterDrainCallbacks.push(callback)
  pumpWrites(scope, scope.terminalGeneration)
}
