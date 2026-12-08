import type { Terminal } from '@xterm/xterm'
import type {
  PredictiveEchoOverlayState,
  PredictiveEchoStyle
} from '../../../../../../shared/terminal/predictive-echo/contracts'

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

/** Convert transparent/translucent theme backgrounds to an opaque cell mask so glyphs never double-draw. */
function resolveOpaqueOverlayBackground(background: string | undefined): string {
  const raw = background?.trim()
  if (!raw || raw.toLowerCase() === 'transparent') {
    return '#000000'
  }
  const rgba = /^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/i.exec(raw)
  if (rgba) {
    return Number(rgba[4]) >= 0.99 ? raw : `rgb(${rgba[1]}, ${rgba[2]}, ${rgba[3]})`
  }
  const hex8 = /^#([0-9a-f]{6})([0-9a-f]{2})$/i.exec(raw)
  if (hex8) {
    return hex8[2]!.toLowerCase() === 'ff' ? raw : `#${hex8[1]}`
  }
  const hex4 = /^#([0-9a-f]{3})([0-9a-f])$/i.exec(raw)
  if (hex4) {
    return hex4[2]!.toLowerCase() === 'f' ? raw : `#${hex4[1]}`
  }
  return raw
}

function resolveCellTextColor(fg: string, style: PredictiveEchoStyle): string {
  if (style === 'dim') {
    return `color-mix(in srgb, ${fg} 55%, transparent)`
  }
  if (style === 'underline') {
    return `color-mix(in srgb, ${fg} 92%, transparent)`
  }
  return fg
}

function applyCellStyle(
  el: HTMLSpanElement,
  kind: 'char' | 'erase',
  style: PredictiveEchoStyle,
  fg: string
): void {
  if (kind === 'erase') {
    el.style.textDecoration = 'none'
    el.style.color = fg
    return
  }
  el.style.color = resolveCellTextColor(fg, style)
  if (style === 'underline') {
    el.style.textDecoration = 'underline'
    el.style.textDecorationStyle = 'dotted'
    el.style.textUnderlineOffset = '2px'
  } else {
    el.style.textDecoration = 'none'
  }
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
  const cellPool: HTMLSpanElement[] = []
  let activeCount = 0
  let metrics: CellMetrics | null = null
  let lastRevision = -1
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
      root.style.position = 'absolute'
      root.style.inset = '0'
      root.style.pointerEvents = 'none'
      root.style.overflow = 'hidden'
      // Sit above WebGL/DOM terminal rows but below xterm's `.xterm-helpers` (z-index: 5) for IME preedit.
      root.style.zIndex = '4'
      root.style.contain = 'layout style'
      root.style.display = 'none'
      const cursor = document.createElement('div')
      cursor.className = 'orca-predictive-echo-cursor'
      cursor.style.position = 'absolute'
      cursor.style.pointerEvents = 'none'
      cursor.style.top = '0'
      cursor.style.left = '0'
      cursor.style.width = '2px'
      cursor.style.opacity = '0.85'
      cursor.style.zIndex = '1'
      root.appendChild(cursor)
      layer = root
      cursorEl = cursor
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
    const el = document.createElement('span')
    el.className = 'orca-predictive-echo-cell'
    el.style.position = 'absolute'
    el.style.top = '0'
    el.style.left = '0'
    el.style.whiteSpace = 'pre'
    el.style.overflow = 'hidden'
    el.style.boxSizing = 'border-box'
    root.appendChild(el)
    cellPool.push(el)
    return el
  }

  const hide = (): void => {
    if (!visible || !layer) {
      return
    }
    layer.style.display = 'none'
    visible = false
  }

  return {
    render(state) {
      if (disposed) {
        return
      }
      if (state.revision === lastRevision && state.visible === visible) {
        return
      }
      lastRevision = state.revision
      if (!state.visible) {
        hide()
        return
      }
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
        applyCellStyle(el, cell.kind, state.style, lastForeground)
      }
      for (let i = count; i < activeCount; i += 1) {
        cellPool[i]!.style.display = 'none'
      }
      activeCount = count
      if (cursorEl) {
        const clampedCol = Math.min(Math.max(0, state.cursorCol), m.cols - 1)
        const clampedRow = Math.min(Math.max(0, state.cursorRow), m.rows - 1)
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
      layer?.remove()
      layer = null
    }
  }
}
