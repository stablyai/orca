import { getCellHeight, getTotalScale } from '../viewport/cell-metrics'
import { cellToViewportPx } from '../viewport/cell-geometry'
import type { TerminalDocumentScope } from '../document-scope'

const MENU_CLEARANCE = 60
import { notify } from '../host-bridge/host-notify'
import { applyXtermSelection, selRange } from './selection-range'
import { viewportPoint, viewportToCell } from '../viewport/viewport-cell'

const EDGE_SCROLL_PX = 40

// Half of the 44 px handle, so a parked one stays fully on screen.
const PARKED_HANDLE_INSET = 22

const EDGE_SCROLL_INTERVAL = 60

export function repositionOverlay(scope: TerminalDocumentScope) {
  if (scope.selMode !== 'select' || !scope.sel || !scope.term) {
    return
  }
  const r = selRange(scope)!
  const sPx = cellToViewportPx(scope, r.start.col, r.start.row)
  const ePx = cellToViewportPx(scope, r.end.col + 1, r.end.row)
  const cellH = getCellHeight(scope) * getTotalScale(scope)
  const viewport = scope.viewportRect()
  // Match native handles: anchor start at the first cell’s top and end at the last cell’s bottom.
  scope.handleStart!.style.left = sPx.x + 'px'
  scope.handleStart!.style.top = sPx.y + 'px'
  scope.handleEnd!.style.left = ePx.x + 'px'
  scope.handleEnd!.style.top = ePx.y + cellH + 'px'
  // A selection that runs past both screen edges would leave no handle to grab, so park both there.
  const parked = sPx.y < 0 && ePx.y >= viewport.height
  if (parked) {
    scope.handleStart!.style.left = PARKED_HANDLE_INSET + 'px'
    scope.handleStart!.style.top = PARKED_HANDLE_INSET + 'px'
    scope.handleEnd!.style.left = viewport.width - PARKED_HANDLE_INSET + 'px'
    scope.handleEnd!.style.top = viewport.height - PARKED_HANDLE_INSET + 'px'
  }
  const startVisible = sPx.y >= 0 && sPx.y <= viewport.height
  const endVisible = ePx.y >= 0 && ePx.y <= viewport.height
  scope.handleStart!.style.visibility = parked || startVisible ? 'visible' : 'hidden'
  scope.handleEnd!.style.visibility = parked || endVisible ? 'visible' : 'hidden'
  let menuCenterX: number, menuY: number, vTransform: string, marginTop: string
  // The menu's 44 pt row, its edge and the 12 px gap must fit on that side.
  if (startVisible && sPx.y > MENU_CLEARANCE) {
    menuCenterX = sPx.x
    menuY = sPx.y
    vTransform = 'translateY(-100%)'
    marginTop = '-12px'
  } else if (endVisible && ePx.y + cellH + MENU_CLEARANCE < viewport.height) {
    menuCenterX = ePx.x
    menuY = ePx.y + cellH
    vTransform = 'translateY(0)'
    marginTop = '12px'
  } else {
    menuCenterX = viewport.width / 2
    menuY = viewport.height / 2
    vTransform = 'translateY(-50%)'
    marginTop = '0'
  }
  // Clamp the pill to visible horizontal bounds near screen edges.
  scope.selMenu!.style.transform = vTransform
  scope.selMenu!.style.marginTop = marginTop
  scope.selMenu!.style.top = menuY + 'px'
  scope.selMenu!.style.left = '0px'
  const EDGE_MARGIN = 8
  const menuW = scope.selMenu!.offsetWidth || 0
  const minLeft = EDGE_MARGIN
  const maxLeft = Math.max(EDGE_MARGIN, viewport.width - menuW - EDGE_MARGIN)
  const desiredLeft = menuCenterX - menuW / 2
  const clampedLeft = Math.max(minLeft, Math.min(maxLeft, desiredLeft))
  scope.selMenu!.style.left = clampedLeft + 'px'
}

export function syncSelectionHandleToViewportPoint(
  scope: TerminalDocumentScope,
  handle: string,
  clientX: number,
  clientY: number
) {
  const c = viewportToCell(scope, clientX, clientY)
  if (!c || !scope.sel) {
    return false
  }
  if (handle === 'start') {
    scope.sel.anchor = c
  } else {
    scope.sel.focus = c
  }
  applyXtermSelection(scope)
  return true
}

export function syncEdgeScrollSelectionEndpoint(scope: TerminalDocumentScope) {
  if (!scope.sel || !scope.sel.activeHandle) {
    return false
  }
  // Held edge drags may emit no touchmove; resample the stored point after each scroll.
  return syncSelectionHandleToViewportPoint(
    scope,
    scope.sel.activeHandle,
    scope.edgeScrollClientX,
    scope.edgeScrollClientY
  )
}

export function startEdgeScroll(scope: TerminalDocumentScope, dir: number) {
  if (scope.edgeScrollDir === dir) {
    return
  }
  stopEdgeScroll(scope)
  scope.edgeScrollDir = dir
  scope.edgeScrollTimer = setInterval(function () {
    if (!scope.term || scope.edgeScrollDir === 0) {
      return
    }
    const beforeY = scope.term.buffer.active.viewportY
    scope.term.scrollLines(scope.edgeScrollDir)
    const afterY = scope.term.buffer.active.viewportY
    if (beforeY === afterY) {
      notify(scope, { type: 'haptic', kind: 'edge-bump' })
      stopEdgeScroll(scope)
      return
    }
    syncEdgeScrollSelectionEndpoint(scope)
    repositionOverlay(scope)
  }, EDGE_SCROLL_INTERVAL)
}

export function stopEdgeScroll(scope: TerminalDocumentScope) {
  if (scope.edgeScrollTimer) {
    clearInterval(scope.edgeScrollTimer)
    scope.edgeScrollTimer = null
  }
  scope.edgeScrollDir = 0
}

export function handleDragMove(
  scope: TerminalDocumentScope,
  handle: string,
  clientX: number,
  clientY: number
) {
  scope.edgeScrollClientX = clientX
  scope.edgeScrollClientY = clientY
  if (!syncSelectionHandleToViewportPoint(scope, handle, clientX, clientY)) {
    return
  }
  repositionOverlay(scope)
  const y = viewportPoint(scope, clientX, clientY).y
  if (y < EDGE_SCROLL_PX) {
    startEdgeScroll(scope, -1)
  } else if (y > scope.viewportRect().height - EDGE_SCROLL_PX) {
    startEdgeScroll(scope, 1)
  } else {
    stopEdgeScroll(scope)
  }
}

export function stopSelectionOverlay(scope: TerminalDocumentScope) {
  stopEdgeScroll(scope)
}

const CHROME_COLOR_KEYS: ReadonlySet<string> = new Set([
  'surface',
  'text',
  'line',
  'pressed',
  'accent'
])

// The app's scheme colours as variables the selection menu and handles read; native owns the tokens.
export function applyChromeColors(scope: TerminalDocumentScope, chrome: unknown) {
  if (!scope.selectionOverlay || !chrome || typeof chrome !== 'object') {
    return
  }
  for (const [key, value] of Object.entries(chrome)) {
    if (CHROME_COLOR_KEYS.has(key) && typeof value === 'string') {
      scope.selectionOverlay.style.setProperty(`--sel-${key}`, value)
    }
  }
}
