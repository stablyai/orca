import type { IBufferCell, Terminal } from '@xterm/xterm'
import type { PredictiveEchoOverlayState } from '../../../../../../shared/terminal/predictive-echo/contracts'
import {
  applyOverlayCellStyle,
  createOverlayCellElement,
  resolveOpaqueOverlayBackground
} from './predictive-echo-overlay-style'

type CellMetrics = {
  key: string
  cols: number
  rows: number
  cellWidth: number
  cellHeight: number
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
  let cursorEl: HTMLDivElement | null = null
  let cursorMaskEl: HTMLSpanElement | null = null
  let reusableCell: IBufferCell | null = null
  const cellPool: HTMLSpanElement[] = []
  let activeCount = 0
  let metrics: CellMetrics | null = null
  let lastRevision = -1
  let lastLiveCursorRow = -1
  let lastLiveCursorCol = -1
  let lastLiveBaseY = -1
  let lastTypographyKey = ''
  let lastForeground = '#ffffff'
  let lastBackground = '#000000'
  let lastCursorColor = ''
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
      const root = document.createElement('div')
      root.className = 'orca-predictive-echo-layer'
      root.setAttribute('aria-hidden', 'true')
      // Sit above WebGL/DOM terminal rows but below xterm's `.xterm-helpers` (z-index: 5) for IME preedit.
      Object.assign(root.style, {
        position: 'absolute',
        inset: '0',
        pointerEvents: 'none',
        overflow: 'hidden',
        zIndex: '4',
        contain: 'layout style',
        display: 'none'
      })
      const cursor = document.createElement('div')
      cursor.className = 'orca-predictive-echo-cursor'
      Object.assign(cursor.style, {
        position: 'absolute',
        pointerEvents: 'none',
        top: '0',
        left: '0',
        width: '2px',
        opacity: '0.85',
        zIndex: '1'
      })
      const mask = createOverlayCellElement('orca-predictive-echo-cursor-mask')
      mask.style.display = 'none'
      root.appendChild(mask)
      root.appendChild(cursor)
      layer = root
      cursorEl = cursor
      cursorMaskEl = mask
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
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1
    const key = `${cols}|${rows}|${terminal.options.fontFamily ?? ''}|${terminal.options.fontSize ?? 14}|${String(terminal.options.fontWeight ?? 'normal')}|${terminal.options.lineHeight ?? 1}|${terminal.options.letterSpacing ?? 0}|${dpr}`
    if (metrics && metrics.key === key) {
      return metrics
    }
    const screen = root.parentElement
    if (!screen) {
      return null
    }
    const rect = screen.getBoundingClientRect()
    const cellWidth = rect.width / cols
    const cellHeight = rect.height / rows
    if (!(cellWidth > 0) || !(cellHeight > 0)) {
      return null
    }
    metrics = { key, cols, rows, cellWidth, cellHeight }
    return metrics
  }

  const syncTypographyAndTheme = (root: HTMLDivElement, cellHeight: number): void => {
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
    const fg = terminal.options.theme?.foreground ?? '#ffffff'
    const bg = resolveOpaqueOverlayBackground(terminal.options.theme?.background)
    const cursorColor = terminal.options.theme?.cursor ?? fg
    lastForeground = fg
    lastBackground = bg
    if (cursorEl && cursorColor !== lastCursorColor) {
      lastCursorColor = cursorColor
      cursorEl.style.backgroundColor = cursorColor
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
    lastLiveCursorRow = -1
    lastLiveCursorCol = -1
    lastLiveBaseY = -1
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
    cursorMaskEl.textContent = cell?.getChars() || ' '
    Object.assign(cursorMaskEl.style, {
      display: 'block',
      width: `${m.cellWidth * width + 0.75}px`,
      height: `${m.cellHeight}px`,
      transform: `translate3d(${maskCol * m.cellWidth}px, ${liveRow * m.cellHeight}px, 0)`,
      backgroundColor: lastBackground,
      boxShadow: `-0.75px 0 0 0 ${lastBackground}`,
      color: lastForeground
    })
  }

  return {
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
      if (
        state.revision === lastRevision &&
        visible &&
        buf.cursorY === lastLiveCursorRow &&
        buf.cursorX === lastLiveCursorCol &&
        buf.baseY === lastLiveBaseY
      ) {
        return
      }
      lastRevision = state.revision
      lastLiveCursorRow = buf.cursorY
      lastLiveCursorCol = buf.cursorX
      lastLiveBaseY = buf.baseY
      const root = ensureLayer()
      if (!root) {
        return
      }
      const m = readMetrics(root)
      if (!m) {
        hide()
        return
      }
      syncTypographyAndTheme(root, m.cellHeight)
      const count = state.cells.length
      for (let i = 0; i < count; i += 1) {
        const cell = state.cells[i]!
        const el = getCellElement(root, i)
        el.textContent = cell.kind === 'erase' ? ' ' : cell.char
        el.style.display = 'block'
        el.style.width = `${m.cellWidth + 0.75}px`
        el.style.height = `${m.cellHeight}px`
        el.style.transform = `translate3d(${cell.col * m.cellWidth}px, ${cell.row * m.cellHeight}px, 0)`
        el.style.backgroundColor = lastBackground
        // Cover fractional-pixel left seams when painting over a bright inverse-video TUI caret.
        el.style.boxShadow = `-0.75px 0 0 0 ${lastBackground}`
        applyOverlayCellStyle(el, cell.kind, state.style, lastForeground)
      }
      for (let i = count; i < activeCount; i += 1) {
        cellPool[i]!.style.display = 'none'
      }
      activeCount = count
      const clampedCol = Math.min(Math.max(0, state.cursorCol), m.cols - 1)
      const clampedRow = Math.min(Math.max(0, state.cursorRow), m.rows - 1)
      renderAuthoritativeCursorMask(state, m, clampedRow, clampedCol)
      if (cursorEl) {
        cursorEl.style.height = `${m.cellHeight}px`
        cursorEl.style.transform = `translate3d(${clampedCol * m.cellWidth}px, ${clampedRow * m.cellHeight}px, 0)`
      }
      if (!visible) {
        root.style.display = 'block'
        visible = true
      }
    },
    invalidateMetrics() {
      metrics = null
    },
    hide,
    dispose() {
      disposed = true
      visible = false
      metrics = null
      activeCount = 0
      cellPool.length = 0
      cursorEl = null
      cursorMaskEl = null
      reusableCell = null
      layer?.remove()
      layer = null
    }
  }
}
