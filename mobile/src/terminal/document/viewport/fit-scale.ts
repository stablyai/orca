import { repositionOverlay } from '../selection/selection-overlay'
import { computeFitScale, flog, updateTransform } from './viewport-transform'
import { getCellHeight, getCellWidth, getTotalScale } from './cell-metrics'
import type { TerminalDocumentScope } from '../document-scope'
import type { TerminalViewportChange } from '../document-host-seams'
import { scheduleDocumentFrame } from '../document-frame-registry'
import { panToNewestRows } from './desktop-grid-pan'
import { emitKeyboardAvoidanceMetrics } from './keyboard-avoidance-metrics'
import { fitDimensionsFromCell } from '../../viewport/terminal-grid-fit'

// How long the text waits at full size for the host's new grid: a slow relay's answer, not an outage.
const RESIZE_HOLD_MS = 3000

// Keep content covering the viewport; smaller dimensions pin top-left rather than floating.
export function clampPan(scope: TerminalDocumentScope) {
  if (!scope.term || !scope.term.element) {
    return
  }
  const ts = getTotalScale(scope)
  const cw = scope.term.element.scrollWidth * ts
  const ch = scope.term.element.scrollHeight * ts
  const { width: vpW, height: vpH } = scope.viewportRect()
  if (cw > vpW) {
    scope.panX = Math.min(0, Math.max(vpW - cw, scope.panX))
  } else {
    scope.panX = 0
  }
  if (ch > vpH) {
    scope.panY = Math.min(0, Math.max(vpH - ch, scope.panY))
  } else if (scope.resizeHoldTimer === null) {
    scope.panY = 0
  }
}

/** The host is about to replace this grid: the phone chose it for the last box, and the new one fits other columns. */
function awaitsHostGrid(scope: TerminalDocumentScope) {
  const cell = { cellWidth: getCellWidth(scope), cellHeight: getCellHeight(scope) }
  const { width, height } = scope.viewportRect()
  if (!scope.term || !scope.hostFrame || cell.cellWidth <= 0 || !isViewportShown(scope)) {
    return false
  }
  const { cols } = scope.term
  const chosen = fitDimensionsFromCell(cell, scope.hostFrame.width, scope.hostFrame.height)
  const next = fitDimensionsFromCell(cell, width, height)
  return chosen?.cols === cols && next !== null && next.cols !== cols
}

// Full-size text pinned left, with its last row where the new grid will put it: at the bottom once
// scrollback fills the box, else under the rows above it.
function holdFullSize(scope: TerminalDocumentScope) {
  const term = scope.term!
  const buffer = term.buffer.active
  const alternate = buffer.type === 'alternate'
  const rowsAbove = alternate ? term.rows : buffer.baseY
  const usedRows = rowsAbove > 0 ? term.rows : buffer.cursorY + 1
  const rowHeight = getCellHeight(scope)
  clearResizeHold(scope)
  scope.fitRetryToken++
  scope.currentScale = 1
  scope.userScale = 1
  scope.panX = 0
  scope.panY = Math.min(scope.viewportRect().height - usedRows * rowHeight, rowsAbove * rowHeight)
  scope.resizeHoldTimer = setTimeout(
    () => applyFitScale(scope, 'resize-unanswered'),
    RESIZE_HOLD_MS
  )
  updateTransform(scope)
  repositionOverlay(scope)
}

function clearResizeHold(scope: TerminalDocumentScope) {
  if (scope.resizeHoldTimer !== null) {
    clearTimeout(scope.resizeHoldTimer)
    scope.resizeHoldTimer = null
  }
}

// Intentional no-op: resizing only phone xterm would change cursor coordinates and corrupt subsequent live PTY repaints.
function adjustRowsForViewport() {}

// Cold xterm layout needs frames before cells are measured; prefer cell width, fall back to stable scrollWidth, and bound retries.
const FIT_RETRY_MAX_FRAMES = 60

function isViewportShown(scope: TerminalDocumentScope) {
  const { width, hidden } = scope.viewportRect()
  return hidden !== true && Number.isFinite(width) && width > 0
}

export function applyFitScale(scope: TerminalDocumentScope, reason: string) {
  clearResizeHold(scope)
  if (!scope.term || !scope.term.element) {
    return
  }
  const token = ++scope.fitRetryToken
  let attempts = 0
  let lastScrollWidth = -1
  function attempt() {
    if (token !== scope.fitRetryToken) {
      return
    }
    if (!scope.term || !scope.term.element) {
      return
    }
    // Hidden grids may not measure cells; defer fit until shown.
    if (!isViewportShown(scope)) {
      scope.fitPending = reason
      return
    }
    attempts++
    const cellW = getCellWidth(scope)
    if (cellW > 0 && scope.term.cols > 0) {
      commitFitScale(scope, reason, attempts, 'cellW')
      return
    }
    const w = scope.term.element.scrollWidth
    if (w > 0 && w === lastScrollWidth) {
      commitFitScale(scope, reason, attempts, 'stableSW')
      return
    }
    lastScrollWidth = w
    if (attempts >= FIT_RETRY_MAX_FRAMES) {
      flog(scope, 'commit-timeout', {
        reason,
        attempts,
        cellW,
        scrollWidth: w,
        cols: scope.term.cols
      })
      commitFitScale(scope, reason, attempts, 'timeout')
      return
    }
    scheduleDocumentFrame(scope, attempt)
  }
  scheduleDocumentFrame(scope, attempt)
}

function commitFitScale(
  scope: TerminalDocumentScope,
  reason: string,
  attempts: number,
  gate: string
) {
  if (!scope.term || !scope.term.element) {
    return
  }
  const preSnapScale = computeFitScale(scope)
  scope.fitPending = null
  scope.currentScale = preSnapScale
  // Snap near-one fits to one so sub-pixel scrollbars cannot create endless non-noop fits.
  if (scope.currentScale >= 0.95) {
    scope.currentScale = 1
  }
  scope.userScale = 1
  scope.panX = 0
  panToNewestRows(scope)
  scope.smoothScrollOffsetY = 0
  updateTransform(scope)
  adjustRowsForViewport()

  const cellW = getCellWidth(scope)
  const sw = scope.term.element.scrollWidth
  const vpW = scope.viewportRect().width
  const expectedW = cellW * scope.term.cols
  const suspect = scope.currentScale === 1 && scope.term.cols > 0 && expectedW > vpW + 1
  if (suspect) {
    flog(scope, 'commit-SUSPECT', {
      reason,
      attempts,
      gate,
      preSnapScale,
      finalScale: scope.currentScale,
      cellW,
      cols: scope.term.cols,
      expectedW,
      scrollWidth: sw,
      vpWidth: vpW
    })
  }
  repositionOverlay(scope)
  // Scale changes drawn row pitch even without new terminal output.
  emitKeyboardAvoidanceMetrics(scope)
}

// Viewport resize invalidates fit for every host, including keyboard and orientation changes.
export function startFitScale(scope: TerminalDocumentScope) {
  const refit = (change: TerminalViewportChange) => {
    // Reshowing the same box preserves pan/zoom unless a hidden fit was deferred.
    if (change === 'shown') {
      if (scope.fitPending !== null) {
        applyFitScale(scope, scope.fitPending)
      }
      return
    }
    if (awaitsHostGrid(scope)) {
      holdFullSize(scope)
      return
    }
    applyFitScale(scope, 'window-resize')
    adjustRowsForViewport()
    repositionOverlay(scope)
    clampPan(scope)
    updateTransform(scope)
  }
  scope.removeViewportRefit = scope.observeViewport(refit)
}

export function stopFitScale(scope: TerminalDocumentScope) {
  clearResizeHold(scope)
  scope.fitRetryToken++
  if (scope.removeViewportRefit) {
    scope.removeViewportRefit()
    scope.removeViewportRefit = null
  }
}
