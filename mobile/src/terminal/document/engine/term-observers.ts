import { afterWritesDrained, disposeTermObservers } from './write-queue'
import { cancelDocumentFrame, scheduleDocumentFrame } from '../document-frame-registry'
import { paintBottomRowBackdrop } from '../viewport/bottom-row-backdrop'
import { reportScrolledUp, updateScrollIndicator } from '../viewport/viewport-transform'
import type { TerminalDocumentScope } from '../document-scope'
import { logFeedAndEvict } from '../selection/selection-state-and-eviction'
import {
  emitKeyboardAvoidanceMetrics,
  scheduleKeyboardAvoidanceMetrics
} from '../viewport/keyboard-avoidance-metrics'
import { emitModesIfChanged } from './mode-mirroring'
import { handleDocumentPredictiveScroll, reconcileDocumentPredictiveEcho } from './predictive-echo'
import { reportLaidOutCellBox } from '../viewport/laid-out-cell-box'

type ObserverVisualSync = {
  frameId: number | null
  needsIndicator: boolean
  needsBackdrop: boolean
}

const observerSyncs = new WeakMap<TerminalDocumentScope, ObserverVisualSync>()

function visualSyncOf(scope: TerminalDocumentScope): ObserverVisualSync {
  let sync = observerSyncs.get(scope)
  if (!sync) {
    sync = { frameId: null, needsIndicator: false, needsBackdrop: false }
    observerSyncs.set(scope, sync)
  }
  return sync
}

function resetObserverVisualSync(scope: TerminalDocumentScope) {
  const sync = observerSyncs.get(scope)
  if (!sync) {
    return
  }
  if (sync.frameId !== null) {
    cancelDocumentFrame(scope, sync.frameId)
    sync.frameId = null
  }
  sync.needsIndicator = false
  sync.needsBackdrop = false
}

function flushObserverVisualSync(scope: TerminalDocumentScope, sync: ObserverVisualSync) {
  const needsIndicator = sync.needsIndicator
  const needsBackdrop = sync.needsBackdrop
  sync.needsIndicator = false
  sync.needsBackdrop = false
  if (!scope.term) {
    return
  }
  if (needsIndicator) {
    updateScrollIndicator(scope, false)
  }
  if (needsBackdrop) {
    paintBottomRowBackdrop(scope)
  }
}

// Coalesce high-frequency scroll/write observer DOM work to at most once per animation frame.
function scheduleObserverVisualSync(
  scope: TerminalDocumentScope,
  indicator: boolean,
  backdrop: boolean
) {
  const sync = visualSyncOf(scope)
  if (indicator) {
    sync.needsIndicator = true
  }
  if (backdrop) {
    sync.needsBackdrop = true
  }
  if (typeof requestAnimationFrame !== 'function') {
    flushObserverVisualSync(scope, sync)
    return
  }
  if (sync.frameId !== null) {
    return
  }
  const frameId = scheduleDocumentFrame(scope, function () {
    sync.frameId = null
    flushObserverVisualSync(scope, sync)
  })
  if (frameId !== -1) {
    sync.frameId = frameId
  } else if (!scope.framesStopped) {
    flushObserverVisualSync(scope, sync)
  }
}

export function attachTermObservers(scope: TerminalDocumentScope) {
  if (!scope.term) {
    return
  }
  disposeTermObservers(scope)
  scope.termObserverDisposables.push({
    dispose: () => resetObserverVisualSync(scope)
  })
  try {
    scope.termObserverDisposables.push(
      scope.term.onLineFeed!(function () {
        logFeedAndEvict(scope)
      })
    )
  } catch {}
  try {
    scope.termObserverDisposables.push(
      scope.term.onScroll!(function () {
        scheduleObserverVisualSync(scope, true, true)
        handleDocumentPredictiveScroll(scope)
      })
    )
  } catch {}
  // Mirror modes after every parsed write so native paste/alternate-screen state needs no round trip.
  try {
    if (scope.term.onWriteParsed) {
      scope.termObserverDisposables.push(
        scope.term.onWriteParsed(function () {
          emitModesIfChanged(scope)
          // Mouse modes decide whether scrollback is the reader's, and output can switch them without a scroll.
          reportScrolledUp(scope)
          scheduleKeyboardAvoidanceMetrics(scope)
          scheduleObserverVisualSync(scope, false, true)
          reconcileDocumentPredictiveEcho(scope)
        })
      )
    }
  } catch {}
  // Dimensions changes miss renderer/DPR swaps; all three cause render events.
  try {
    if (scope.term.onRender) {
      scope.termObserverDisposables.push(
        scope.term.onRender(function (event?: { start?: number; end?: number }) {
          reportLaidOutCellBox(scope)
          const lastRow = (scope.term?.rows || 1) - 1
          if (!event || typeof event.end !== 'number' || event.end >= lastRow) {
            paintBottomRowBackdrop(scope)
          }
        })
      )
    }
  } catch {}
  afterWritesDrained(scope, function () {
    emitModesIfChanged(scope)
    emitKeyboardAvoidanceMetrics(scope)
  })
}
