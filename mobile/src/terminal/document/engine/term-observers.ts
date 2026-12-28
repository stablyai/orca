import { afterWritesDrained, disposeTermObservers } from './write-queue'
import { scheduleSizeDimRefresh } from '../dir-listing-size-dim'
import { cancelDocumentFrame, scheduleDocumentFrame } from '../document-frame-registry'
import { paintBottomRowBackdrop } from '../viewport/bottom-row-backdrop'
import { reportScrolledUp, updateScrollIndicator } from '../viewport/viewport-transform'
import type { TerminalDocumentScope } from '../document-scope'
import { observeRowMoves } from '../selection/selection-state-and-eviction'
import { repositionOverlay } from '../selection/selection-overlay'
import { applyXtermSelection, selectionColumnsChanged } from '../selection/selection-range'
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
  needsSelection: boolean
}

const observerSyncs = new WeakMap<TerminalDocumentScope, ObserverVisualSync>()

function visualSyncOf(scope: TerminalDocumentScope): ObserverVisualSync {
  let sync = observerSyncs.get(scope)
  if (!sync) {
    sync = { frameId: null, needsIndicator: false, needsBackdrop: false, needsSelection: false }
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
  sync.needsSelection = false
}

function flushObserverVisualSync(scope: TerminalDocumentScope, sync: ObserverVisualSync) {
  const needsIndicator = sync.needsIndicator
  const needsBackdrop = sync.needsBackdrop
  const needsSelection = sync.needsSelection || selectionColumnsChanged(scope)
  sync.needsIndicator = false
  sync.needsBackdrop = false
  sync.needsSelection = false
  if (!scope.term) {
    return
  }
  if (needsSelection) {
    applyXtermSelection(scope)
  }
  if (needsIndicator) {
    updateScrollIndicator(scope, false)
  }
  if (needsIndicator || needsSelection) {
    repositionOverlay(scope)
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

function scheduleSelectionSync(scope: TerminalDocumentScope) {
  visualSyncOf(scope).needsSelection = true
  scheduleObserverVisualSync(scope, false, false)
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
    scope.termObserverDisposables.push(observeRowMoves(scope, () => scheduleSelectionSync(scope)))
  } catch {}
  try {
    scope.termObserverDisposables.push(
      scope.term.onScroll!(function () {
        scheduleObserverVisualSync(scope, true, true)
        scheduleSizeDimRefresh(scope)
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
          scheduleSizeDimRefresh(scope)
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
