import type { PredictiveEchoOverlayState } from '../../../../../src/shared/terminal/predictive-echo/contracts'
import type { TerminalDocumentScope } from '../document-scope'
import type { TerminalDocumentCell } from '../document-terminal-shape'
import { getCellHeight, getCellWidth } from '../viewport/cell-metrics'
import {
  readDocumentCursorMask,
  type DocumentCursorMask
} from './predictive-echo-overlay-cursor-mask'
import {
  createBlankDocumentCursorCell,
  paintDocumentCursor,
  readDocumentCursorCell,
  resolveDocumentBarCursorWidth,
  resolveDocumentCursorStyle,
  subscribeDocumentOverlayFocusChanges,
  type DocumentOverlayCursorCell
} from './predictive-echo-overlay-cursor'
import {
  paintBox,
  resolveOverlayThemeColors,
  resolveStyledFg
} from './predictive-echo-overlay-style'

export type DocumentPredictiveEchoOverlay = {
  render: (state: PredictiveEchoOverlayState) => void
  hide: () => void
  dispose: () => void
}

const clampToGrid = (index: number, size: number) =>
  Math.min(Math.max(0, index), Math.max(0, size - 1))

const blockGlyphKey = (cell: DocumentOverlayCursorCell) =>
  `${cell.char}:${cell.bold ? 1 : 0}:${cell.italic ? 1 : 0}:${cell.decoration}:${cell.decorationStyle}`

const cursorMaskKey = (mask: DocumentCursorMask) =>
  `${mask.col}:${mask.chars}:${mask.width}:${mask.bg}:${mask.fg}:${mask.extraCss}`

/** Lazy cell overlay mounted inside `.xterm-screen` so mobile pan/pinch transforms apply natively. */
export function createDocumentPredictiveEchoOverlay(
  scope: TerminalDocumentScope
): DocumentPredictiveEchoOverlay {
  let layer: HTMLDivElement | null = null
  let cursorEl: HTMLSpanElement | null = null
  let cursorMaskEl: HTMLSpanElement | null = null
  let reusableCell: TerminalDocumentCell | undefined
  const cellPool: HTMLSpanElement[] = []
  let activeCount = 0
  let lastKey = ''
  let lastState: PredictiveEchoOverlayState | null = null
  let unsubscribeFocus: (() => void) | null = null
  let visible = false
  let disposed = false

  function ensureLayer(): HTMLDivElement | null {
    const screen = !disposed
      ? scope.term?.element?.querySelector<HTMLElement>('.xterm-screen')
      : null
    if (!screen) {
      return null
    }
    if (layer?.parentElement === screen) {
      return layer
    }
    const doc = screen.ownerDocument || document
    if (!layer) {
      const root = doc.createElement('div')
      root.className = 'orca-mobile-predictive-echo-layer'
      root.setAttribute('aria-hidden', 'true')
      root.style.cssText =
        'position:absolute;top:0;right:0;bottom:0;left:0;pointer-events:none;overflow:hidden;z-index:4;display:none'
      const mask = doc.createElement('span')
      mask.className = 'orca-mobile-predictive-echo-cursor-mask'
      mask.style.display = 'none'
      const cursor = doc.createElement('span')
      cursor.className = 'orca-mobile-predictive-echo-cursor'
      cursor.style.cssText =
        'position:absolute;pointer-events:none;top:0;left:0;white-space:pre;overflow:hidden;box-sizing:border-box;z-index:1;text-decoration:none;display:none'
      root.appendChild(mask)
      root.appendChild(cursor)
      layer = root
      cursorMaskEl = mask
      cursorEl = cursor
    }
    screen.appendChild(layer)
    return layer
  }

  function takeReusableCell(): TerminalDocumentCell | undefined {
    reusableCell = reusableCell || scope.term?.buffer.active.getNullCell?.()
    return reusableCell
  }

  function getCellElement(root: HTMLDivElement, index: number): HTMLSpanElement {
    const existing = cellPool[index]
    if (existing) {
      return existing
    }
    const el = (root.ownerDocument || document).createElement('span')
    el.className = 'orca-mobile-predictive-echo-cell'
    root.appendChild(el)
    cellPool.push(el)
    return el
  }

  function paintPredictedCells(
    root: HTMLDivElement,
    state: PredictiveEchoOverlayState,
    { fg, bg }: { fg: string; bg: string },
    cellW: number,
    cellH: number
  ): void {
    const styledFg = resolveStyledFg(fg, bg, state.style)
    const charCss =
      state.style === 'underline' ? ';text-decoration:underline;text-decoration-style:dotted' : ''
    state.cells.forEach((cell, index) => {
      const erased = cell.kind === 'erase'
      paintBox(
        getCellElement(root, index),
        erased ? ' ' : cell.char,
        [cell.col * cellW, cell.row * cellH, cellW, cellH],
        bg,
        erased ? fg : styledFg,
        erased ? '' : charCss
      )
    })
    for (let i = state.cells.length; i < activeCount; i++) {
      cellPool[i].style.display = 'none'
    }
    activeCount = state.cells.length
  }

  function paintCursorMask(mask: DocumentCursorMask | null, cellW: number, cellH: number): void {
    if (!cursorMaskEl) {
      return
    }
    if (!mask) {
      cursorMaskEl.style.display = 'none'
      return
    }
    paintBox(
      cursorMaskEl,
      mask.chars,
      [mask.col * cellW, mask.row * cellH, cellW * mask.width, cellH],
      mask.bg,
      mask.fg,
      mask.extraCss
    )
  }

  function hide(): void {
    lastKey = ''
    lastState = null
    unsubscribeFocus?.()
    unsubscribeFocus = null
    if (cursorMaskEl) {
      cursorMaskEl.style.display = 'none'
    }
    if (visible && layer) {
      layer.style.display = 'none'
      visible = false
    }
  }

  const overlay: DocumentPredictiveEchoOverlay = {
    render(state) {
      if (disposed || !scope.term) {
        return
      }
      if (!state.visible) {
        hide()
        return
      }
      const term = scope.term
      const buf = term.buffer.active
      const opts = term.options
      const colors = resolveOverlayThemeColors(term)
      const cursorStyle = resolveDocumentCursorStyle(term)
      const barWidth = cursorStyle === 'bar' ? resolveDocumentBarCursorWidth(term) : 0
      const predCol = clampToGrid(state.cursorCol, term.cols)
      const predRow = clampToGrid(state.cursorRow, term.rows)
      const mask = readDocumentCursorMask(
        term,
        state,
        { row: predRow, col: predCol },
        colors,
        takeReusableCell
      )
      const isBlock = cursorStyle === 'block'
      const cursorCell =
        isBlock || cursorStyle === 'underline' || cursorStyle === 'outline'
          ? readDocumentCursorCell(term, state, predRow, predCol, takeReusableCell(), isBlock)
          : createBlankDocumentCursorCell(predCol)
      const cursorKey = `${cursorStyle}:${barWidth}:${colors.cursorColor}:${colors.cursorAccent}:${cursorCell.drawCol}:${cursorCell.width}:${isBlock ? blockGlyphKey(cursorCell) : ''}`
      const key = `${state.revision}|${buf.cursorY}|${buf.cursorX ?? 0}|${buf.baseY}|${colors.fg}|${colors.bg}|${cursorKey}|${mask ? cursorMaskKey(mask) : ''}`
      if (visible && key === lastKey) {
        return
      }
      lastKey = key
      lastState = state
      const root = ensureLayer()
      const cellW = getCellWidth(scope)
      const cellH = getCellHeight(scope)
      if (!root || !(cellW > 0) || !(cellH > 0)) {
        hide()
        return
      }
      root.style.fontFamily = opts.fontFamily || 'monospace'
      root.style.fontSize = `${opts.fontSize || 14}px`
      root.style.fontWeight = opts.fontWeight || 'normal'
      root.style.lineHeight = `${cellH}px`
      paintPredictedCells(root, state, colors, cellW, cellH)
      paintCursorMask(mask, cellW, cellH)
      if (cursorEl) {
        paintDocumentCursor(cursorEl, {
          style: cursorStyle,
          barWidth,
          cellW,
          cellH,
          row: predRow,
          cell: cursorCell,
          fontWeightBold: opts.fontWeightBold || 'bold',
          cursorColor: colors.cursorColor,
          cursorAccent: colors.cursorAccent
        })
      }
      if (!visible) {
        root.style.display = 'block'
        visible = true
        unsubscribeFocus ??= subscribeDocumentOverlayFocusChanges(term, () => {
          if (!disposed && visible && lastState) {
            overlay.render(lastState)
          }
        })
      }
    },
    hide,
    dispose() {
      disposed = true
      visible = false
      lastKey = ''
      lastState = null
      unsubscribeFocus?.()
      unsubscribeFocus = null
      activeCount = cellPool.length = 0
      cursorEl = cursorMaskEl = null
      reusableCell = undefined
      layer?.parentNode?.removeChild(layer)
      layer = null
    }
  }

  return overlay
}
