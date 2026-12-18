// What a terminal leaves on screen after `\r` and `\b`, keeping SGR styling per cell.

// oxlint-disable-next-line no-control-regex -- matches the ESC byte that introduces CSI sequences.
const TOKEN_RE = /\u001b\[[0-9;:?]*[ -/]*[@-~]|[\s\S]/gu
const RESET = '\u001b[0m'

type Cell = { char: string; style: string }

/** `\r` moves the cursor to column 0 and `\b` one cell left; later characters overwrite cells, the rest stay. */
export function settleCarriageControls(text: string): string {
  if (!text.includes('\r') && !text.includes('\b')) {
    return text
  }
  // SGR sequences in effect since the last plain reset; replayed before each cell that needs them.
  let style = ''
  return text
    .split('\n')
    .map((line) => {
      const lineStyle = style
      const cells: Cell[] = []
      let cursor = 0
      for (const token of line.match(TOKEN_RE) ?? []) {
        if (token === '\r') {
          cursor = 0
        } else if (token === '\b') {
          cursor = Math.max(0, cursor - 1)
        } else if (token.length > 1 && token.startsWith('\u001b[')) {
          // Other CSI sequences (cursor moves, erases) are dropped, as the ANSI parser drops them.
          if (token.endsWith('m')) {
            style = token === RESET || token === '\u001b[m' ? '' : style + token
          }
        } else {
          cells[cursor++] = { char: token, style }
        }
      }
      let out = ''
      let current = lineStyle
      for (const cell of cells) {
        if (cell.style !== current) {
          out += (current === '' ? '' : RESET) + cell.style
          current = cell.style
        }
        out += cell.char
      }
      // Leaves the parser in the style the line ended with, which carries to the next line.
      return style === current ? out : out + (current === '' ? '' : RESET) + style
    })
    .join('\n')
}
