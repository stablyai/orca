import type { PredictiveEchoOverlayState } from '../../../../../src/shared/terminal/predictive-echo/contracts'
import { isBoxDrawingOrBorderChar } from '../../../../../src/shared/terminal/predictive-echo/policy'
import type { TerminalDocumentCell, TerminalDocumentTerminal } from '../document-terminal-shape'
import { unzoomedBoxPx } from '../terminal-text-unzoom'

export type DocumentOverlayCursorStyle = 'block' | 'underline' | 'bar' | 'outline' | 'none'

export type DocumentOverlayCursorCell = {
  drawCol: number
  width: number
  char: string
  bold: boolean
  italic: boolean
  decoration: string
  decorationStyle: string
}

const UNDERLINE_STYLES: Record<number, string> = {
  2: 'double',
  3: 'wavy',
  4: 'dotted',
  5: 'dashed'
}

/** Match xterm's effective cursor shape (mobile's inert textarea renders cursorInactiveStyle). */
export function resolveDocumentCursorStyle(
  term: TerminalDocumentTerminal
): DocumentOverlayCursorStyle {
  if (term.modes?.showCursor === false) {
    return 'block'
  }
  const core = term._core
  const focused = core?._coreBrowserService?.isFocused ?? !term.textarea?.readOnly
  if (!focused) {
    return term.options.cursorInactiveStyle ?? 'outline'
  }
  return core?.coreService?.decPrivateModes?.cursorStyle ?? term.options.cursorStyle ?? 'block'
}

export function resolveDocumentBarCursorWidth(term: TerminalDocumentTerminal): number {
  const raw = term.options.cursorWidth
  return typeof raw === 'number' && Number.isFinite(raw) ? Math.max(1, Math.floor(raw)) : 1
}

function isSuppressedDocumentSuggestionCell(
  c: TerminalDocumentCell | undefined,
  col: number,
  predRow: number,
  liveRow: number,
  liveCol: number
): boolean {
  if (!c || predRow !== liveRow || col < liveCol || !c.isDim?.()) {
    return false
  }
  return !isBoxDrawingOrBorderChar(c.getChars?.() || ' ')
}

export function readDocumentCellDecorations(c: TerminalDocumentCell | undefined): string {
  if (!c) {
    return ''
  }
  return `${c.isUnderline?.() ? ' underline' : ''}${c.isStrikethrough?.() ? ' line-through' : ''}${c.isOverline?.() ? ' overline' : ''}`.trim()
}

export function createBlankDocumentCursorCell(
  drawCol: number,
  char = ''
): DocumentOverlayCursorCell {
  return {
    drawCol,
    width: 1,
    char,
    bold: false,
    italic: false,
    decoration: '',
    decorationStyle: ''
  }
}

export function readDocumentCursorCell(
  term: TerminalDocumentTerminal,
  state: PredictiveEchoOverlayState,
  predRow: number,
  predCol: number,
  reusableCell: TerminalDocumentCell | undefined,
  needsChar: boolean
): DocumentOverlayCursorCell {
  for (let i = state.cells.length - 1; i >= 0; i--) {
    const cell = state.cells[i]
    if (cell.row === predRow && cell.col === predCol) {
      const dotted = needsChar && cell.kind === 'char' && state.style === 'underline'
      return {
        drawCol: predCol,
        width: 1,
        char: needsChar ? (cell.kind === 'erase' ? ' ' : cell.char) : '',
        bold: false,
        italic: false,
        decoration: dotted ? 'underline' : '',
        decorationStyle: dotted ? 'dotted' : ''
      }
    }
  }
  const buf = term.buffer.active
  const liveRow = buf.cursorY
  const liveCol = buf.cursorX ?? 0
  const line = buf.getLine(buf.baseY + predRow)
  let drawCol = predCol
  let c = line?.getCell?.(drawCol, reusableCell)
  const blank = () => createBlankDocumentCursorCell(predCol, needsChar ? ' ' : '')
  if (isSuppressedDocumentSuggestionCell(c, drawCol, predRow, liveRow, liveCol)) {
    return blank()
  }
  if (c?.getWidth?.() === 0 && drawCol > 0) {
    const leadCol = drawCol - 1
    if (state.cells.some((cell) => cell.row === predRow && cell.col === leadCol)) {
      return blank()
    }
    const leadCell = line?.getCell?.(leadCol, reusableCell)
    if (isSuppressedDocumentSuggestionCell(leadCell, leadCol, predRow, liveRow, liveCol)) {
      return blank()
    }
    drawCol = leadCol
    c = leadCell
  }
  return {
    drawCol,
    width: Math.max(1, c?.getWidth?.() ?? 1),
    char: needsChar ? (c?.isInvisible?.() ? ' ' : c?.getChars?.() || ' ') : '',
    bold: needsChar && Boolean(c?.isBold?.()),
    italic: needsChar && Boolean(c?.isItalic?.()),
    decoration: needsChar ? readDocumentCellDecorations(c) : '',
    decorationStyle:
      needsChar && c?.isUnderline?.() ? (UNDERLINE_STYLES[c.getUnderlineStyle?.() ?? 0] ?? '') : ''
  }
}

export function subscribeDocumentOverlayFocusChanges(
  term: TerminalDocumentTerminal,
  onFocusChange: () => void
): () => void {
  let active = true
  let queued = false
  const run = () => {
    queued = false
    if (active) {
      onFocusChange()
    }
  }
  const handle = () => {
    if (!active || queued) {
      return
    }
    queued = true
    if (typeof queueMicrotask === 'function') {
      queueMicrotask(run)
    } else {
      Promise.resolve().then(run)
    }
  }
  const textarea = term.textarea
  const win = textarea?.ownerDocument?.defaultView ?? null
  textarea?.addEventListener?.('focus', handle)
  textarea?.addEventListener?.('blur', handle)
  win?.addEventListener('focus', handle)
  win?.addEventListener('blur', handle)
  return () => {
    active = false
    textarea?.removeEventListener?.('focus', handle)
    textarea?.removeEventListener?.('blur', handle)
    win?.removeEventListener('focus', handle)
    win?.removeEventListener('blur', handle)
  }
}

export function paintDocumentCursor(
  el: HTMLSpanElement,
  params: {
    style: DocumentOverlayCursorStyle
    barWidth: number
    cellW: number
    cellH: number
    row: number
    cell: DocumentOverlayCursorCell
    fontWeightBold: string
    cursorColor: string
    cursorAccent: string
  }
): void {
  const { style, barWidth, cellW, cellH, row, cell, fontWeightBold, cursorColor, cursorAccent } =
    params
  if (style === 'none') {
    el.textContent = ''
    el.style.display = 'none'
    return
  }
  el.style.display = 'block'
  el.style.height = unzoomedBoxPx(cellH)
  el.style.transform = `translate3d(${unzoomedBoxPx(cell.drawCol * cellW)},${unzoomedBoxPx(row * cellH)},0)`
  if (style !== 'underline') {
    el.style.borderBottom = 'none'
  }
  if (style !== 'outline') {
    el.style.boxShadow = 'none'
  }
  if (style === 'block') {
    el.textContent = cell.char
    el.style.width = unzoomedBoxPx(cellW * cell.width)
    el.style.backgroundColor = cursorColor
    el.style.color = cursorAccent
    el.style.fontWeight = cell.bold ? fontWeightBold : ''
    el.style.fontStyle = cell.italic ? 'italic' : ''
    el.style.textDecoration = cell.decoration || 'none'
    el.style.textDecorationStyle = cell.decorationStyle
    return
  }
  el.textContent = ''
  el.style.color = ''
  el.style.fontWeight = ''
  el.style.fontStyle = ''
  el.style.textDecoration = 'none'
  el.style.textDecorationStyle = ''
  if (style === 'bar') {
    el.style.width = unzoomedBoxPx(barWidth)
    el.style.backgroundColor = cursorColor
    return
  }
  el.style.width = unzoomedBoxPx(cellW * cell.width)
  el.style.backgroundColor = 'transparent'
  if (style === 'underline') {
    el.style.borderBottom = `${unzoomedBoxPx(1)} solid ${cursorColor}`
    return
  }
  el.style.boxShadow = `inset 0 0 0 ${unzoomedBoxPx(1)} ${cursorColor}`
}
