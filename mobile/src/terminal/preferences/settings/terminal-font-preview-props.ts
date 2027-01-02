import type { TerminalFontStyle } from '../terminal-font-style'

export type TerminalFontPreviewProps = {
  textScale: number
  fontStyle: TerminalFontStyle
  /** The terminal width the column count is for. */
  columnsWidth: number
  height: number
}
