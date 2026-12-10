import type {
  PredictiveEchoOverlayState,
  PredictiveEchoStyle
} from '../../../../../src/shared/terminal/predictive-echo/contracts'
import type { TerminalDocumentCell, TerminalDocumentTerminal } from '../document-terminal-shape'

export type DocumentOverlayCursorStyle = 'block' | 'underline' | 'bar' | 'outline' | 'none'

export type DocumentOverlayCursorCell = {
  drawCol: number
  width: number
  char: string
  bold: boolean
  italic: boolean
}

const ANSI_KEYS =
  'black,red,green,yellow,blue,magenta,cyan,white,brightBlack,brightRed,brightGreen,brightYellow,brightBlue,brightMagenta,brightCyan,brightWhite'.split(
    ','
  )

export function parseRgb(color: string | undefined): [number, number, number] | null {
  const raw = color ? color.trim() : ''
  const hex = /^#([0-9a-f]{6}|[0-9a-f]{3})(?:[0-9a-f]{1,2})?$/i.exec(raw)
  if (hex) {
    const h = hex[1]
    const n = (i: number) =>
      h.length === 6
        ? Number.parseInt(h.slice(i * 2, i * 2 + 2), 16)
        : Number.parseInt(h[i], 16) * 17
    return [n(0), n(1), n(2)]
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(raw)
  return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : null
}

export function resolveOpaqueBg(bg: string | undefined): string {
  const rgb = parseRgb(bg)
  if (rgb) {
    return `rgb(${Math.round(rgb[0])},${Math.round(rgb[1])},${Math.round(rgb[2])})`
  }
  const t = bg ? bg.trim() : ''
  return t && t.toLowerCase() !== 'transparent' ? t : '#000000'
}

// Chrome 74 / iOS 15.1 safe dimming without CSS `color-mix()` or element opacity bleed.
export function resolveStyledFg(fg: string, bg: string, style: PredictiveEchoStyle): string {
  const w = style === 'dim' ? 0.55 : style === 'underline' ? 0.92 : 1
  const f = w < 1 ? parseRgb(fg) : null
  const b = f ? parseRgb(bg) : null
  if (!f || !b) {
    return fg
  }
  const m = (i: number) => Math.round(f[i] * w + b[i] * (1 - w))
  return `rgb(${m(0)},${m(1)},${m(2)})`
}

export function resolveAnsiColor(
  isRgb: boolean,
  isPalette: boolean,
  code: number,
  liveAnsi: readonly ({ css?: string } | undefined)[] | undefined,
  theme: Record<string, string> | undefined,
  fallback: string
): string {
  if (isRgb) {
    return `rgb(${(code >> 16) & 255},${(code >> 8) & 255},${code & 255})`
  }
  if (!isPalette || code < 0 || code > 255) {
    return fallback
  }
  if (liveAnsi?.[code]?.css) {
    return liveAnsi[code].css
  }
  if (code < 16) {
    return theme?.[ANSI_KEYS[code]] || fallback
  }
  if (code < 232) {
    const n = code - 16
    const ch = (v: number) => (v === 0 ? 0 : 55 + v * 40)
    return `rgb(${ch(Math.floor(n / 36))},${ch(Math.floor((n % 36) / 6))},${ch(n % 6)})`
  }
  const g = 8 + (code - 232) * 10
  return `rgb(${g},${g},${g})`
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
      return {
        drawCol: predCol,
        width: 1,
        char: needsChar ? (cell.kind === 'erase' ? ' ' : cell.char) : '',
        bold: false,
        italic: false
      }
    }
  }
  const buf = term.buffer.active
  const line = buf.getLine(buf.baseY + predRow)
  let drawCol = predCol
  let c = line?.getCell?.(drawCol, reusableCell)
  if (c?.getWidth?.() === 0 && drawCol > 0) {
    c = line?.getCell?.(--drawCol, reusableCell)
  }
  return {
    drawCol,
    width: Math.max(1, c?.getWidth?.() ?? 1),
    char: needsChar ? (c?.isInvisible?.() ? ' ' : c?.getChars?.() || ' ') : '',
    bold: needsChar && Boolean(c?.isBold?.()),
    italic: needsChar && Boolean(c?.isItalic?.())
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

export function paintBox(
  el: HTMLSpanElement,
  text: string,
  rect: [number, number, number, number],
  bg: string,
  color: string,
  extraCss = ''
): void {
  el.textContent = text
  el.style.cssText = `position:absolute;top:0;left:0;white-space:pre;overflow:hidden;box-sizing:border-box;display:block;width:${rect[2] + 0.75}px;height:${rect[3]}px;transform:translate3d(${rect[0]}px,${rect[1]}px,0);background:${bg};box-shadow:-0.75px 0 0 0 ${bg};color:${color};text-decoration:none${extraCss}`
}

export function paintDocumentCursor(
  el: HTMLSpanElement,
  params: {
    style: DocumentOverlayCursorStyle
    barWidth: number
    cellW: number
    cellH: number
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
    cellW,
    cellH,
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
    el.textContent = ''
    el.style.display = 'none'
    return
  }
  el.style.display = 'block'
  el.style.height = `${cellH}px`
  el.style.transform = `translate3d(${drawCol * cellW}px,${row * cellH}px,0)`
  if (style !== 'underline') {
    el.style.borderBottom = 'none'
  }
  if (style !== 'outline') {
    el.style.boxShadow = 'none'
  }
  if (style === 'block') {
    el.textContent = char
    el.style.width = `${cellW * widthCells}px`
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
  el.style.width = `${cellW * widthCells}px`
  el.style.backgroundColor = 'transparent'
  if (style === 'underline') {
    el.style.borderBottom = `1px solid ${cursorColor}`
    return
  }
  el.style.boxShadow = `inset 0 0 0 1px ${cursorColor}`
}
