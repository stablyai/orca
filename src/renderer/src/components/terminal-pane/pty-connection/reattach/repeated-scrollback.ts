import { Unicode11Addon } from '@xterm/addon-unicode11'
import { Terminal } from '@xterm/xterm'
import { terminalHasStoredInlineImages } from '@/lib/pane-manager/terminal-rendering/pane-inline-images'
import { activateOrcaTerminalUnicodeProvider } from '#shared/terminal/appearance/terminal-unicode-provider'

type TerminalWithInternalBuffers = Terminal & {
  _core?: {
    _bufferService?: {
      buffers?: {
        normal?: {
          ybase: number
          ydisp: number
          savedY: number
          lines: { splice(start: number, deleteCount: number): void }
        }
      }
    }
  }
}

function readRows(terminal: Terminal, count: number): string[] {
  const { normal } = terminal.buffer
  return Array.from(
    { length: count },
    (_, row) => normal.getLine(row)?.translateToString(true).trimEnd() ?? ''
  )
}

/** Most rows at the end of `older` that `history` holds too, reaching back to the start of either. */
function countRepeatedRows(older: string[], history: string[]): number {
  for (let end = history.length; end > 0; end--) {
    const count = Math.min(older.length, end)
    let matched = 0
    while (matched < count && older.at(-1 - matched) === history[end - 1 - matched]) {
      matched++
    }
    if (matched === count) {
      return count
    }
  }
  return 0
}

/** The rows `ansi` fills once painted, parsed apart from the pane so none of its own are pushed out. */
export async function readHistoryRows(
  ansi: string,
  grid: { cols: number; rows: number; scrollback: number | undefined }
): Promise<string[]> {
  const terminal = new Terminal({ ...grid, allowProposedApi: true })
  try {
    terminal.loadAddon(new Unicode11Addon())
    activateOrcaTerminalUnicodeProvider(terminal)
    await new Promise<void>((resolve) => terminal.write(ansi, resolve))
    return readRows(terminal, terminal.buffer.normal.length)
  } finally {
    terminal.dispose()
  }
}

/**
 * Drops the scrollback rows that saved history, about to be painted below them, repeats. The pane
 * keeps every row the history lacks.
 */
export function dropRepeatedScrollback(terminal: Terminal, historyRows: string[]): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: our own xterm has these fields; a missing one skips the work.
  const normal = (terminal as TerminalWithInternalBuffers)._core?._bufferService?.buffers?.normal
  // Saved history carries no images.
  if (
    !normal ||
    terminal.buffer.active.type !== 'normal' ||
    terminalHasStoredInlineImages(terminal)
  ) {
    return
  }
  const repeated = countRepeatedRows(readRows(terminal, normal.ybase), historyRows)
  // xterm has no public call that removes scrollback from its newest end.
  normal.lines.splice(normal.ybase - repeated, repeated)
  normal.ybase -= repeated
  normal.ydisp = Math.min(normal.ydisp, normal.ybase)
  normal.savedY = Math.max(normal.savedY - repeated, 0)
}
