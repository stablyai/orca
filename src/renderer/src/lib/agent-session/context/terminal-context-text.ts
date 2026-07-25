import type { IBuffer, IBufferCell, IBufferLine, Terminal } from '@xterm/xterm'
import { isWideGlyphWrapPadding } from '../../../../../shared/terminal/viewport/terminal-line-applied-columns'

const CONTEXT_SCROLLBACK_ROWS = 800
const KITTY_PLACEHOLDER = '\u{10EEEE}'

// Why: SerializeAddon output is a replay stream whose cursor moves encode visible gaps (#38888).
// Copy Context passes the pane scrollback (#10395). Fork and continuation keep the 800-row default.
export function readTerminalContextText(
  terminal: Pick<Terminal, 'buffer' | 'cols'>,
  scrollbackRows = CONTEXT_SCROLLBACK_ROWS
): string {
  const rows =
    Number.isFinite(scrollbackRows) && scrollbackRows >= 0
      ? Math.floor(scrollbackRows)
      : CONTEXT_SCROLLBACK_ROWS
  const { active, alternate, normal } = terminal.buffer
  const { cols } = terminal
  const text = readBufferText(normal, Math.max(0, normal.baseY - rows), cols)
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

// Joins soft wraps before trimming so a printed space at a wrap boundary survives.
function readBufferText(buffer: IBuffer, firstRow: number, cols: number): string {
  const lines: string[] = []
  let logicalLine = ''
  for (let row = firstRow; row < buffer.length; row++) {
    const line = buffer.getLine(row)
    if (!line) {
      continue
    }
    const next = buffer.getLine(row + 1)
    // Why: alternate-buffer lines keep their old width after a shrink; only the visible columns count.
    const end = next?.isWrapped && isWideGlyphWrapPadding(line, next, cols) ? cols - 1 : cols
    logicalLine += readRowText(line, end)
    if (!next?.isWrapped) {
      lines.push(logicalLine.trimEnd())
      logicalLine = ''
    }
  }
  while (lines.at(-1) === '') {
    lines.pop()
  }
  return lines.join('\n')
}
