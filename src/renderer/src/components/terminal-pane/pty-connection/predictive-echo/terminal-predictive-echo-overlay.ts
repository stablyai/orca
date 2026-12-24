import type { IBufferCell, Terminal } from '@xterm/xterm'
import type { PredictiveEchoOverlayState } from '../../../../../../shared/terminal/predictive-echo/contracts'
import {
  applyOverlayCursorStyle,
  createBlankOverlayCursorCell,
  readOverlayCursorCell,
  resolveOverlayBarCursorWidth,
  resolveOverlayCursorStyle,
  subscribeOverlayFocusChanges
} from './predictive-echo-overlay-cursor'
import {
  applyOverlayCellStyle,
  createOverlayCellElement,
  createOverlayLayerDom,
  resolveOverlayThemeColors,
  type OverlayThemeColors
} from './predictive-echo-overlay-style'

type CellMetrics = {
  key: string
  cols: number
  rows: number
  cellWidth: number
  cellHeight: number
}

const MASK_UNDERLINE_STYLES: Record<number, string> = {
  2: 'double',
  3: 'wavy',
  4: 'dotted',
  5: 'dashed'
}

export type TerminalPredictiveEchoOverlay = {
  render: (state: PredictiveEchoOverlayState) => void
  invalidateMetrics: () => void
  hide: () => void
  dispose: () => void
}

/**
 * Non-destructive DOM cell overlay mounted lazily inside `.xterm-screen` on the first visible
 * prediction so idle terminals carry zero extra DOM nodes or React renders.
 */
export function createTerminalPredictiveEchoOverlay(
  terminal: Terminal
): TerminalPredictiveEchoOverlay {
  let layer: HTMLDivElement | null = null
  let cursorEl: HTMLSpanElement | null = null
  let cursorMaskEl: HTMLSpanElement | null = null
  let reusableCell: IBufferCell | null = null
  const cellPool: HTMLSpanElement[] = []
  let activeCount = 0
  let metrics: CellMetrics | null = null
  let lastRevision = -1
  let lastRenderKey = ''
  let lastTypographyKey = ''
  let lastState: PredictiveEchoOverlayState | null = null
  let unsubscribeFocus: (() => void) | null = null
  let visible = false
  let disposed = false

  const ensureLayer = (): HTMLDivElement | null => {
    if (disposed) {
      return null
    }
    if (layer?.isConnected) {
      return layer
    }
    const screen = terminal.element?.querySelector<HTMLElement>('.xterm-screen')
    if (!screen) {
      return null
    }
    if (!layer) {
      const dom = createOverlayLayerDom()
      layer = dom.root
      cursorEl = dom.cursor
      cursorMaskEl = dom.mask
    }
    screen.appendChild(layer)
    metrics = null
    return layer
  }

  const readMetrics = (root: HTMLDivElement): CellMetrics | null => {
    const cols = terminal.cols
    const rows = terminal.rows
    if (cols <= 0 || rows <= 0) {
      return null
    }
    const screen = root.parentElement
    if (!screen) {
      return null
    }
    const rect = screen.getBoundingClientRect()
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1
    // Why: cell size follows the screen box, so a width-only resize must bust the cache too.
    const key = `${cols}|${rows}|${rect.width}|${rect.height}|${terminal.options.fontFamily ?? ''}|${terminal.options.fontSize ?? 14}|${String(terminal.options.fontWeight ?? 'normal')}|${terminal.options.lineHeight ?? 1}|${terminal.options.letterSpacing ?? 0}|${dpr}`
    if (metrics && metrics.key === key) {
      return metrics
    }
    const cellWidth = rect.width / cols
    const cellHeight = rect.height / rows
    if (!(cellWidth > 0) || !(cellHeight > 0)) {
      return null
    }
    metrics = { key, cols, rows, cellWidth, cellHeight }
    return metrics
  }

  const syncTypography = (root: HTMLDivElement, cellHeight: number): void => {
    const fontFamily = terminal.options.fontFamily ?? 'monospace'
    const fontSize = terminal.options.fontSize ?? 14
    const fontWeight = String(terminal.options.fontWeight ?? 'normal')
    const letterSpacing = terminal.options.letterSpacing ?? 0
    const typographyKey = `${fontFamily}|${fontSize}|${fontWeight}|${letterSpacing}|${cellHeight}`
    if (typographyKey !== lastTypographyKey) {
      lastTypographyKey = typographyKey
      root.style.fontFamily = fontFamily
      root.style.fontSize = `${fontSize}px`
      root.style.fontWeight = fontWeight
      root.style.letterSpacing = letterSpacing ? `${letterSpacing}px` : '0px'
      root.style.lineHeight = `${cellHeight}px`
    }
  }

  const getCellElement = (root: HTMLDivElement, index: number): HTMLSpanElement => {
    const existing = cellPool[index]
    if (existing) {
      return existing
    }
    const el = createOverlayCellElement('orca-predictive-echo-cell')
    root.appendChild(el)
    cellPool.push(el)
    return el
  }

  const hide = (): void => {
    lastRenderKey = ''
    lastState = null
    unsubscribeFocus?.()
    unsubscribeFocus = null
    if (cursorMaskEl) {
      cursorMaskEl.style.display = 'none'
    }
    if (!visible || !layer) {
      return
    }
    layer.style.display = 'none'
    visible = false
  }

  const renderAuthoritativeCursorMask = (
    state: PredictiveEchoOverlayState,
    m: CellMetrics,
    colors: OverlayThemeColors,
    predRow: number,
    predCol: number
  ): void => {
    if (!cursorMaskEl) {
      return
    }
    const buf = terminal.buffer.active
    const liveRow = buf.cursorY
    const liveCol = buf.cursorX
    if (
      liveRow < 0 ||
      liveRow >= m.rows ||
      liveCol < 0 ||
      liveCol >= m.cols ||
      (liveRow === predRow && liveCol === predCol) ||
      state.cells.some((c) => c.row === liveRow && c.col === liveCol)
    ) {
      cursorMaskEl.style.display = 'none'
      return
    }
    reusableCell ??= buf.getNullCell()
    const line = buf.getLine(buf.baseY + liveRow)
    let maskCol = liveCol
    let cell = line?.getCell(maskCol, reusableCell)
    if (cell?.getWidth() === 0 && maskCol > 0) {
      maskCol -= 1
      cell = line?.getCell(maskCol, reusableCell)
    }
    const width = Math.max(1, cell?.getWidth() ?? 1)
    cursorMaskEl.textContent = cell?.isInvisible() ? ' ' : cell?.getChars() || ' '
    const decoration = [
      cell?.isUnderline() ? 'underline' : '',
      cell?.isStrikethrough() ? 'line-through' : '',
      cell?.isOverline() ? 'overline' : ''
    ]
      .filter(Boolean)
      .join(' ')
    Object.assign(cursorMaskEl.style, {
      display: 'block',
      width: `${m.cellWidth * width + 0.75}px`,
      height: `${m.cellHeight}px`,
      transform: `translate3d(${maskCol * m.cellWidth}px, ${liveRow * m.cellHeight}px, 0)`,
      backgroundColor: colors.bg,
      boxShadow: `-0.75px 0 0 0 ${colors.bg}`,
      // Why: the mask repaints the live glyph, so keep its dim/bold/italic/decoration styling.
      color: cell?.isDim() ? `color-mix(in srgb, ${colors.fg} 55%, transparent)` : colors.fg,
      fontWeight: cell?.isBold() ? String(terminal.options.fontWeightBold ?? 'bold') : '',
      fontStyle: cell?.isItalic() ? 'italic' : '',
      textDecoration: decoration || 'none',
      textDecorationStyle: cell?.isUnderline()
        ? (MASK_UNDERLINE_STYLES[cell.getUnderlineStyle()] ?? '')
        : ''
    })
  }

  const overlay: TerminalPredictiveEchoOverlay = {
    render(state) {
      if (disposed) {
        return
      }
      if (!state.visible) {
        if (state.revision === lastRevision && !visible) {
          return
        }
        lastRevision = state.revision
        hide()
        return
      }
      const buf = terminal.buffer.active
      const colors = resolveOverlayThemeColors(terminal)
      const cursorStyle = resolveOverlayCursorStyle(terminal)
      const barWidth = cursorStyle === 'bar' ? resolveOverlayBarCursorWidth(terminal) : 0
      const clampedCol = Math.min(Math.max(0, state.cursorCol), Math.max(0, terminal.cols - 1))
      const clampedRow = Math.min(Math.max(0, state.cursorRow), Math.max(0, terminal.rows - 1))
      const needsCursorCell =
        cursorStyle === 'block' || cursorStyle === 'underline' || cursorStyle === 'outline'
      const isBlock = cursorStyle === 'block'
      const cursorCell = needsCursorCell
        ? readOverlayCursorCell(
            terminal,
            state,
            clampedRow,
            clampedCol,
            (reusableCell ??= buf.getNullCell()),
            isBlock
          )
        : createBlankOverlayCursorCell(clampedCol)
      const blockGlyphKey = isBlock
        ? `${cursorCell.char}|${cursorCell.bold ? 1 : 0}|${cursorCell.italic ? 1 : 0}|${cursorCell.decoration}|${cursorCell.decorationStyle}|${cursorCell.underlineOffset ? 1 : 0}`
        : ''
      const root = ensureLayer()
      if (!root) {
        hide()
        return
      }
      const m = readMetrics(root)
      if (!m) {
        hide()
        return
      }
      // Why: metrics in the key so a font/screen resize repaints even at the same revision.
      const renderKey = `${state.revision}|${buf.cursorY}|${buf.cursorX}|${buf.baseY}|${colors.fg}|${colors.bg}|${colors.cursorColor}|${colors.cursorAccent}|${cursorStyle}|${barWidth}|${cursorCell.drawCol}|${cursorCell.width}|${blockGlyphKey}|${m.cellWidth}|${m.cellHeight}|${terminal.options.fontFamily ?? ''}|${terminal.options.fontSize ?? 14}|${String(terminal.options.fontWeight ?? 'normal')}|${terminal.options.letterSpacing ?? 0}`
      if (visible && renderKey === lastRenderKey) {
        return
      }
      lastRevision = state.revision
      lastRenderKey = renderKey
      lastState = state
      syncTypography(root, m.cellHeight)
      const count = state.cells.length
      for (let i = 0; i < count; i += 1) {
        const cell = state.cells[i]!
        const el = getCellElement(root, i)
        el.textContent = cell.kind === 'erase' ? ' ' : cell.char
        el.style.display = 'block'
        el.style.width = `${m.cellWidth + 0.75}px`
        el.style.height = `${m.cellHeight}px`
        el.style.transform = `translate3d(${cell.col * m.cellWidth}px, ${cell.row * m.cellHeight}px, 0)`
        el.style.backgroundColor = colors.bg
        // Cover fractional-pixel left seams when painting over a bright inverse-video TUI caret.
        el.style.boxShadow = `-0.75px 0 0 0 ${colors.bg}`
        applyOverlayCellStyle(el, cell.kind, state.style, colors.fg)
      }
      for (let i = count; i < activeCount; i += 1) {
        cellPool[i]!.style.display = 'none'
      }
      activeCount = count
      renderAuthoritativeCursorMask(state, m, colors, clampedRow, clampedCol)
      if (cursorEl) {
        applyOverlayCursorStyle(cursorEl, {
          style: cursorStyle,
          barWidth,
          cellWidth: m.cellWidth,
          cellHeight: m.cellHeight,
          row: clampedRow,
          cell: cursorCell,
          fontWeightBold: String(terminal.options.fontWeightBold ?? 'bold'),
          cursorColor: colors.cursorColor,
          cursorAccent: colors.cursorAccent
        })
      }
      if (!visible) {
        root.style.display = 'block'
        visible = true
        unsubscribeFocus ??= subscribeOverlayFocusChanges(terminal, () => {
          if (!disposed && visible && lastState) {
            overlay.render(lastState)
          }
        })
      }
    },
    invalidateMetrics() {
      metrics = null
      lastRenderKey = ''
    },
    hide,
    dispose() {
      disposed = true
      visible = false
      metrics = null
      lastRenderKey = ''
      lastState = null
      unsubscribeFocus?.()
      unsubscribeFocus = null
      activeCount = 0
      cellPool.length = 0
      cursorEl = null
      cursorMaskEl = null
      reusableCell = null
      layer?.remove()
      layer = null
    }
  }

  return overlay
}
