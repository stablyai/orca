import type { IBufferCell, Terminal } from '@xterm/xterm'
import type { PredictiveEchoOverlayState } from '../../../../../../shared/terminal/predictive-echo/contracts'
import { isBoxDrawingOrBorderChar } from '../../../../../../shared/terminal/predictive-echo/policy'
import type { TerminalWithInternalCore } from './predictive-echo-overlay-style'

export type OverlayCursorStyle = 'block' | 'underline' | 'bar' | 'outline' | 'none'

export type OverlayCursorCell = {
  drawCol: number
  width: number
  char: string
  bold: boolean
  italic: boolean
  decoration: string
  decorationStyle: string
  underlineOffset: boolean
}

const UNDERLINE_STYLES: Record<number, string> = {
  2: 'double',
  3: 'wavy',
  4: 'dotted',
  5: 'dashed'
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

function isSuppressedSuggestionCell(
  cell: IBufferCell | undefined,
  col: number,
  predRow: number,
  liveRow: number,
  liveCol: number
): boolean {
  if (!cell || predRow !== liveRow || col < liveCol || !cell.isDim()) {
    return false
  }
  const ch = cell.getChars() || ' '
  return !isBoxDrawingOrBorderChar(ch)
}

export function readCellDecorations(cell: IBufferCell | undefined): string {
  if (!cell) {
    return ''
  }
  return `${cell.isUnderline() ? ' underline' : ''}${cell.isStrikethrough() ? ' line-through' : ''}${cell.isOverline() ? ' overline' : ''}`.trim()
}

export function readCellDecorationStyle(cell: IBufferCell | undefined): string {
  return cell?.isUnderline() ? (UNDERLINE_STYLES[cell.getUnderlineStyle()] ?? '') : ''
}

export function createBlankOverlayCursorCell(drawCol: number, char = ''): OverlayCursorCell {
  return {
    drawCol,
    width: 1,
    char,
    bold: false,
    italic: false,
    decoration: '',
    decorationStyle: '',
    underlineOffset: false
  }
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
      const dotted = needsChar && cell.kind === 'char' && state.style === 'underline'
      return {
        drawCol: predCol,
        width: 1,
        char: needsChar ? (cell.kind === 'erase' ? ' ' : cell.char) : '',
        bold: false,
        italic: false,
        decoration: dotted ? 'underline' : '',
        decorationStyle: dotted ? 'dotted' : '',
        underlineOffset: dotted
      }
    }
  }
  const buf = terminal.buffer.active
  const line = buf.getLine(buf.baseY + predRow)
  let drawCol = predCol
  let cell = line?.getCell(drawCol, reusableCell)
  const blank = (): OverlayCursorCell => createBlankOverlayCursorCell(predCol, needsChar ? ' ' : '')
  if (isSuppressedSuggestionCell(cell, drawCol, predRow, buf.cursorY, buf.cursorX)) {
    return blank()
  }
  if (cell?.getWidth() === 0 && drawCol > 0) {
    const leadCol = drawCol - 1
    if (state.cells.some((c) => c.row === predRow && c.col === leadCol)) {
      return blank()
    }
    const leadCell = line?.getCell(leadCol, reusableCell)
    if (isSuppressedSuggestionCell(leadCell, leadCol, predRow, buf.cursorY, buf.cursorX)) {
      return blank()
    }
    drawCol = leadCol
    cell = leadCell
  }
  return {
    drawCol,
    width: Math.max(1, cell?.getWidth() ?? 1),
    char: needsChar ? (cell?.isInvisible() ? ' ' : cell?.getChars() || ' ') : '',
    bold: needsChar && Boolean(cell?.isBold()),
    italic: needsChar && Boolean(cell?.isItalic()),
    decoration: needsChar ? readCellDecorations(cell) : '',
    decorationStyle: needsChar ? readCellDecorationStyle(cell) : '',
    underlineOffset: false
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
    cell: OverlayCursorCell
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
    cell,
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
  el.style.transform = `translate3d(${cell.drawCol * cellWidth}px, ${row * cellHeight}px, 0)`
  if (style !== 'underline') {
    el.style.borderBottom = 'none'
  }
  if (style !== 'outline') {
    el.style.boxShadow = 'none'
  }
  if (style === 'block') {
    el.textContent = cell.char
    el.style.width = `${cellWidth * cell.width}px`
    el.style.backgroundColor = cursorColor
    el.style.color = cursorAccent
    el.style.fontWeight = cell.bold ? fontWeightBold : ''
    el.style.fontStyle = cell.italic ? 'italic' : ''
    el.style.textDecoration = cell.decoration || 'none'
    el.style.textDecorationStyle = cell.decorationStyle
    el.style.textUnderlineOffset = cell.underlineOffset ? '2px' : ''
    return
  }
  el.textContent = ''
  el.style.color = ''
  el.style.fontWeight = ''
  el.style.fontStyle = ''
  el.style.textDecoration = 'none'
  el.style.textDecorationStyle = ''
  el.style.textUnderlineOffset = ''
  if (style === 'bar') {
    el.style.width = `${barWidth}px`
    el.style.backgroundColor = cursorColor
    return
  }
  el.style.width = `${cellWidth * cell.width}px`
  el.style.backgroundColor = 'transparent'
  if (style === 'underline') {
    el.style.borderBottom = `1px solid ${cursorColor}`
    return
  }
  el.style.boxShadow = `inset 0 0 0 1px ${cursorColor}`
}
