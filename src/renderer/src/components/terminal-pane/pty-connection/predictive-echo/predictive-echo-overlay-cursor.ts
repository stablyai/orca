import type { IBufferCell, Terminal } from '@xterm/xterm'
import type { PredictiveEchoOverlayState } from '../../../../../../shared/terminal/predictive-echo/contracts'
import type { TerminalWithInternalCore } from './predictive-echo-overlay-style'

export type OverlayCursorStyle = 'block' | 'underline' | 'bar' | 'outline' | 'none'

export type OverlayCursorCell = {
  drawCol: number
  width: number
  char: string
  bold: boolean
  italic: boolean
}

/** Match xterm's effective cursor shape (DECSCUSR override, user option, inactive style, or inverse TUI caret). */
export function resolveOverlayCursorStyle(terminal: TerminalWithInternalCore): OverlayCursorStyle {
  if (terminal.modes?.showCursor === false) {
    return 'block'
  }
  const core = terminal._core
  const focused = core?._coreBrowserService?.isFocused ?? true
  if (!focused) {
    return terminal.options.cursorInactiveStyle ?? 'outline'
  }
  return core?.coreService?.decPrivateModes?.cursorStyle ?? terminal.options.cursorStyle ?? 'block'
}

export function resolveOverlayBarCursorWidth(terminal: Terminal): number {
  const raw = terminal.options.cursorWidth
  return typeof raw === 'number' && Number.isFinite(raw) ? Math.max(1, Math.floor(raw)) : 1
}

export function readOverlayCursorCell(
  terminal: Terminal,
  state: PredictiveEchoOverlayState,
  predRow: number,
  predCol: number,
  reusableCell: IBufferCell,
  needsChar: boolean
): OverlayCursorCell {
  for (let i = state.cells.length - 1; i >= 0; i -= 1) {
    const cell = state.cells[i]!
    if (cell.row === predRow && cell.col === predCol) {
      return {
        drawCol: predCol,
        width: 1,
        char: needsChar ? (cell.kind === 'erase' ? ' ' : cell.char) : '',
        bold: false,
        italic: false
      }
    }
  }
  const buf = terminal.buffer.active
  const line = buf.getLine(buf.baseY + predRow)
  let drawCol = predCol
  let cell = line?.getCell(drawCol, reusableCell)
  if (cell?.getWidth() === 0 && drawCol > 0) {
    drawCol -= 1
    cell = line?.getCell(drawCol, reusableCell)
  }
  return {
    drawCol,
    width: Math.max(1, cell?.getWidth() ?? 1),
    char: needsChar ? (cell?.isInvisible() ? ' ' : cell?.getChars() || ' ') : '',
    bold: needsChar && Boolean(cell?.isBold()),
    italic: needsChar && Boolean(cell?.isItalic())
  }
}

export function subscribeOverlayFocusChanges(
  terminal: Terminal,
  onFocusChange: () => void
): () => void {
  let active = true
  let queued = false
  // Defer one microtask so xterm's CoreBrowserService._cachedIsFocused expires first.
  const handle = (): void => {
    if (!active || queued) {
      return
    }
    queued = true
    queueMicrotask(() => {
      queued = false
      if (active) {
        onFocusChange()
      }
    })
  }
  const textarea = terminal.textarea
  const win = textarea?.ownerDocument?.defaultView ?? null
  textarea?.addEventListener('focus', handle)
  textarea?.addEventListener('blur', handle)
  win?.addEventListener('focus', handle)
  win?.addEventListener('blur', handle)
  return () => {
    active = false
    textarea?.removeEventListener('focus', handle)
    textarea?.removeEventListener('blur', handle)
    win?.removeEventListener('focus', handle)
    win?.removeEventListener('blur', handle)
  }
}

export function applyOverlayCursorStyle(
  el: HTMLSpanElement,
  params: {
    style: OverlayCursorStyle
    barWidth: number
    cellWidth: number
    cellHeight: number
    row: number
    drawCol: number
    widthCells: number
    char: string
    bold: boolean
    italic: boolean
    fontWeightBold: string
    cursorColor: string
    cursorAccent: string
  }
): void {
  const {
    style,
    barWidth,
    cellWidth,
    cellHeight,
    row,
    drawCol,
    widthCells,
    char,
    bold,
    italic,
    fontWeightBold,
    cursorColor,
    cursorAccent
  } = params
  if (style === 'none') {
    el.style.display = 'none'
    el.textContent = ''
    return
  }
  el.style.display = 'block'
  el.style.height = `${cellHeight}px`
  el.style.transform = `translate3d(${drawCol * cellWidth}px, ${row * cellHeight}px, 0)`
  if (style !== 'underline') {
    el.style.borderBottom = 'none'
  }
  if (style !== 'outline') {
    el.style.boxShadow = 'none'
  }
  if (style === 'block') {
    el.textContent = char
    el.style.width = `${cellWidth * widthCells}px`
    el.style.backgroundColor = cursorColor
    el.style.color = cursorAccent
    el.style.fontWeight = bold ? fontWeightBold : ''
    el.style.fontStyle = italic ? 'italic' : ''
    return
  }
  el.textContent = ''
  el.style.color = ''
  el.style.fontWeight = ''
  el.style.fontStyle = ''
  if (style === 'bar') {
    el.style.width = `${barWidth}px`
    el.style.backgroundColor = cursorColor
    return
  }
  el.style.width = `${cellWidth * widthCells}px`
  el.style.backgroundColor = 'transparent'
  if (style === 'underline') {
    el.style.borderBottom = `1px solid ${cursorColor}`
    return
  }
  el.style.boxShadow = `inset 0 0 0 1px ${cursorColor}`
}
