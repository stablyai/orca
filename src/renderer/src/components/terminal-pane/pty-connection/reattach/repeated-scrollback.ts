import type { Terminal } from '@xterm/xterm'
import { terminalHasStoredInlineImages } from '@/lib/pane-manager/terminal-rendering/pane-inline-images'

function readRows(terminal: Terminal, start: number, end: number): string {
  const rows: string[] = []
  for (let row = start; row < end; row++) {
    rows.push(terminal.buffer.normal.getLine(row)?.translateToString(true).trimEnd() ?? '')
  }
  return `\n${rows.join('\n')}\n`
}

/**
 * Drops the pane's `olderRows` top rows if the saved history painted below them holds every one, in
 * order. Otherwise all stay: a row only the pane still has must not disappear.
 */
export function dropRepeatedScrollback(terminal: Terminal, olderRows: number): void {
  const { baseY, length } = terminal.buffer.normal
  // Saved history carries no images.
  if (olderRows <= 0 || olderRows > baseY || terminalHasStoredInlineImages(terminal)) {
    return
  }
  const restored = readRows(terminal, olderRows, length)
  if (!restored.includes(readRows(terminal, 0, olderRows))) {
    return
  }
  // xterm trims its oldest rows when the limit shrinks; it has no call for that.
  const limit = terminal.options.scrollback
  terminal.options.scrollback = baseY - olderRows
  terminal.options.scrollback = limit
}
