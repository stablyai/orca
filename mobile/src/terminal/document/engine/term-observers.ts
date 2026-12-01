import { afterWritesDrained, disposeTermObservers } from './write-queue'
import { paintBottomRowBackdrop } from '../viewport/bottom-row-backdrop'
import { reportScrolledUp, updateScrollIndicator } from '../viewport/viewport-transform'
import type { TerminalDocumentScope } from '../document-scope'
import { logFeedAndEvict } from '../selection/selection-state-and-eviction'
import {
  emitKeyboardAvoidanceMetrics,
  scheduleKeyboardAvoidanceMetrics
} from '../viewport/keyboard-avoidance-metrics'
import { emitModesIfChanged } from './mode-mirroring'
import { reportLaidOutCellBox } from '../viewport/laid-out-cell-box'

export function attachTermObservers(scope: TerminalDocumentScope) {
  if (!scope.term) {
    return
  }
  disposeTermObservers(scope)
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
        updateScrollIndicator(scope, false)
        paintBottomRowBackdrop(scope)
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
          paintBottomRowBackdrop(scope)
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
