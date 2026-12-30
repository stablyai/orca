import type { IBuffer, IBufferCell, IBufferLine, Terminal } from '@xterm/xterm'
import { isWideGlyphWrapPadding } from '../../../../../shared/terminal/viewport/terminal-line-applied-columns'

const CONTEXT_SCROLLBACK_ROWS = 800
const KITTY_PLACEHOLDER = '\u{10EEEE}'

// Why: SerializeAddon output is a replay stream whose cursor moves encode visible gaps (#38888).
export function readTerminalContextText(terminal: Pick<Terminal, 'buffer' | 'cols'>): string {
  const { active, alternate, normal } = terminal.buffer
  const { cols } = terminal
  const text = readBufferText(normal, Math.max(0, normal.baseY - CONTEXT_SCROLLBACK_ROWS), cols)
  return active.type === 'alternate' ? `${text}\n${readBufferText(alternate, 0, cols)}` : text
}

function readRowText(line: IBufferLine, end: number): string {
  const text = line.translateToString(false, 0, end)
  if (!text.includes(KITTY_PLACEHOLDER)) {
    return text
  }

  // Only marks in the placeholder cell are coordinates. The next cell can itself be a mark.
  let result = ''
  let cell: IBufferCell | undefined
  for (let col = 0; col < end; col += cell?.getWidth() || 1) {
    cell = line.getCell(col, cell)
    const chars = cell?.getChars() || ' '
    result += chars.startsWith(KITTY_PLACEHOLDER) ? ' ' : chars
  }
  return result
}

function readBufferText(buffer: IBuffer, firstRow: number, cols: number): string {
  const lines = readBufferLogicalLines(buffer, firstRow, cols).map((line) => line.text)
  while (lines.at(-1) === '') {
    lines.pop()
  }
  return lines.join('\n')
}

// Joins soft wraps before trimming so a printed space at a wrap boundary survives; row is where the line starts.
export function readBufferLogicalLines(
  buffer: IBuffer,
  firstRow: number,
  cols: number
): { row: number; text: string }[] {
  const lines: { row: number; text: string }[] = []
  let logicalLine = ''
  let logicalRow = -1
  for (let row = firstRow; row < buffer.length; row++) {
    const line = buffer.getLine(row)
    if (!line) {
      continue
    }
    if (logicalRow === -1) {
      logicalRow = row
    }
    const next = buffer.getLine(row + 1)
    // Why: alternate-buffer lines keep their old width after a shrink; only the visible columns count.
    const end = next?.isWrapped && isWideGlyphWrapPadding(line, next, cols) ? cols - 1 : cols
    logicalLine += readRowText(line, end)
    if (!next?.isWrapped) {
      lines.push({ row: logicalRow, text: logicalLine.trimEnd() })
      logicalLine = ''
      logicalRow = -1
    }
  }
  return lines
}
