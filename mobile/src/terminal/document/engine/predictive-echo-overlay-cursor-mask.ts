import type { PredictiveEchoOverlayState } from '../../../../../src/shared/terminal/predictive-echo/contracts'
import type { TerminalDocumentCell, TerminalDocumentTerminal } from '../document-terminal-shape'
import { readDocumentCellDecorations } from './predictive-echo-overlay-cursor'
import {
  resolveAnsiColor,
  resolveOpaqueBg,
  resolveStyledFg,
  type OverlayThemeColors
} from './predictive-echo-overlay-style'

/** The live cell under xterm's own cursor, repainted without it while the prediction draws its own. */
export type DocumentCursorMask = {
  row: number
  col: number
  chars: string
  width: number
  bg: string
  fg: string
  extraCss: string
}

function cellBackground(
  c: TerminalDocumentCell,
  term: TerminalDocumentTerminal,
  themeBg: string
): string {
  return resolveOpaqueBg(
    c.isBgDefault()
      ? themeBg
      : resolveAnsiColor(
          Boolean(c.isBgRGB?.()),
          Boolean(c.isBgPalette?.()),
          c.getBgColor?.() ?? -1,
          term._core?._themeService?.colors?.ansi,
          term.options.theme,
          themeBg
        )
  )
}

function cellForeground(
  c: TerminalDocumentCell,
  term: TerminalDocumentTerminal,
  themeFg: string,
  bg: string
): string {
  const isPalette = Boolean(c.isFgPalette?.())
  const code = c.getFgColor?.() ?? -1
  const bright =
    c.isBold?.() &&
    isPalette &&
    code >= 0 &&
    code < 8 &&
    term.options.drawBoldTextInBrightColors !== false
  const fg = c.isFgDefault?.()
    ? themeFg
    : resolveAnsiColor(
        Boolean(c.isFgRGB?.()),
        isPalette,
        bright ? code + 8 : code,
        term._core?._themeService?.colors?.ansi,
        term.options.theme,
        themeFg
      )
  return c.isDim?.() ? resolveStyledFg(fg, bg, 'dim') : fg
}

function cellTextCss(c: TerminalDocumentCell, term: TerminalDocumentTerminal): string {
  const decorations = readDocumentCellDecorations(c)
  return `${c.isBold?.() ? `;font-weight:${term.options.fontWeightBold || 'bold'}` : ''}${c.isItalic?.() ? ';font-style:italic' : ''}${decorations ? `;text-decoration:${decorations}` : ''}`
}

/** Null when the prediction already covers the live cursor cell, or that cell is off the grid. */
export function readDocumentCursorMask(
  term: TerminalDocumentTerminal,
  state: PredictiveEchoOverlayState,
  prediction: { row: number; col: number },
  colors: Pick<OverlayThemeColors, 'fg' | 'bg'>,
  takeReusableCell: () => TerminalDocumentCell | undefined
): DocumentCursorMask | null {
  const buf = term.buffer.active
  const row = buf.cursorY
  const liveCol = buf.cursorX ?? 0
  const onGrid = row >= 0 && row < term.rows && liveCol >= 0 && liveCol < term.cols
  if (
    !onGrid ||
    (row === prediction.row && liveCol === prediction.col) ||
    state.cells.some((cell) => cell.row === row && cell.col === liveCol)
  ) {
    return null
  }
  const reusableCell = takeReusableCell()
  const line = buf.getLine(buf.baseY + row)
  let col = liveCol
  let c = line?.getCell?.(col, reusableCell)
  if (c?.getWidth?.() === 0 && col > 0) {
    c = line?.getCell?.(--col, reusableCell)
  }
  if (!c) {
    return { row, col, chars: ' ', width: 1, bg: colors.bg, fg: colors.fg, extraCss: '' }
  }
  const bg = cellBackground(c, term, colors.bg)
  return {
    row,
    col,
    chars: c.isInvisible?.() ? ' ' : c.getChars?.() || ' ',
    width: Math.max(1, c.getWidth?.() ?? 1),
    bg,
    fg: cellForeground(c, term, colors.fg, bg),
    extraCss: cellTextCss(c, term)
  }
}
