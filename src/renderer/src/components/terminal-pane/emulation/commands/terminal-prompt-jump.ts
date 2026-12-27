import type { IBuffer, IBufferCell, IDisposable, IMarker, Terminal } from '@xterm/xterm'
import {
  markTerminalFollowOutput,
  markTerminalPinnedViewport,
  syncTerminalScrollIntentFromViewport
} from '@/lib/pane-manager/terminal-scroll/terminal-scroll-intent'

const MAX_REMEMBERED = 1_000

/**
 * Shell prompts with the command typed at them, by the prompt's first line: a prompt can take several lines, and an
 * empty one starts with the same line.
 * Why text, not xterm markers: a tab left hidden is unmounted and later repainted from a snapshot, which keeps the
 * rows but no markers. Shared by all panes, because the same text is a prompt in any of them.
 */
const shellCommands = new Map<string, Set<string>>()

function dropOldest(remembered: Map<string, unknown> | Set<string>): void {
  if (remembered.size > MAX_REMEMBERED) {
    remembered.delete(remembered.keys().next().value ?? '')
  }
}

/** Without spaces, because where a long line wraps, and so which spaces end a row, depends on the pane's width. */
function readRow(buffer: IBuffer, row: number): string {
  return buffer.getLine(row)?.translateToString(true).replace(/\s+/g, '') ?? ''
}

/** The whole line that starts at this row. */
function readLine(buffer: IBuffer, row: number): string {
  let text = readRow(buffer, row)
  for (let next = row + 1; buffer.getLine(next)?.isWrapped; next += 1) {
    text += readRow(buffer, next)
  }
  return text
}

function readRows(buffer: IBuffer, first: number, last: number): string {
  let text = ''
  for (let row = first; row <= last; row += 1) {
    text += readRow(buffer, row)
  }
  return text
}

function rememberShellCommand(buffer: IBuffer, promptStart: number, emptyPrompt: string): void {
  const cursorRow = buffer.baseY + buffer.cursorY
  let row = promptStart
  if (row < 0 || row > cursorRow) {
    // The prompt was painted without its mark (Ctrl+L, a restored tab), so take the command above the output. That is
    // its last row if zsh broke a long command itself.
    row = cursorRow - 1
    while (buffer.getLine(row)?.isWrapped) {
      row -= 1
    }
  }
  // Some prompts begin with a blank row.
  while (row < cursorRow && !readRow(buffer, row)) {
    row += 1
  }
  const text = readRows(buffer, row, cursorRow)
  // PowerShell reports an empty Enter as a command too. OMP marks its messages with nothing after B, on the same row.
  if (!text || (text === emptyPrompt && buffer.cursorX === 0)) {
    return
  }
  const firstLine = readLine(buffer, row)
  const commands = shellCommands.get(firstLine) ?? new Set()
  commands.delete(text)
  commands.add(text)
  dropOldest(commands)
  shellCommands.delete(firstLine)
  shellCommands.set(firstLine, commands)
  dropOldest(shellCommands)
}

function startsShellCommand(buffer: IBuffer, row: number): boolean {
  const firstLine = readLine(buffer, row)
  const commands = shellCommands.get(firstLine)
  if (!commands || commands.has(firstLine)) {
    return commands !== undefined
  }
  const longest = Math.max(...Array.from(commands, (command) => command.length))
  let text = ''
  for (let next = row; text.length < longest && next < buffer.length; next += 1) {
    text += readRow(buffer, next)
  }
  return Array.from(commands).some((command) => text.startsWith(command))
}

/** Follows the shell's OSC 133 marks: A begins a prompt, B ends it, and C begins the output of the command typed there. */
export function trackShellCommands(terminal: Terminal): IDisposable {
  let promptStart: IMarker | undefined
  let emptyPrompt = ''
  return terminal.parser.registerOscHandler(133, (payload) => {
    const buffer = terminal.buffer.active
    const mark = payload.split(';', 1)[0]
    if (buffer.type !== 'normal') {
      return true
    }
    if (mark === 'A') {
      promptStart?.dispose()
      promptStart = terminal.registerMarker(0)
      emptyPrompt = ''
    } else if (mark === 'B' && promptStart && !promptStart.isDisposed) {
      emptyPrompt = readRows(buffer, promptStart.line, buffer.baseY + buffer.cursorY)
    } else if (mark === 'C') {
      rememberShellCommand(buffer, promptStart?.line ?? -1, emptyPrompt)
      promptStart?.dispose()
      promptStart = undefined
      emptyPrompt = ''
    }
    return true
  })
}

/**
 * Claude Code and Codex send no marks, but only a sent message starts a row like this: Claude's `❯` has a background,
 * and Codex's `›` is bold and dim. In their input boxes and menus the same glyphs are plain or only bold.
 */
function startsAgentMessage(cell: IBufferCell | undefined): boolean {
  const glyph = cell?.getChars()
  return Boolean(
    cell &&
    ((glyph === '❯' && !cell.isBgDefault()) || (glyph === '›' && cell.isBold() && cell.isDim()))
  )
}

function isPromptRow(buffer: IBuffer, row: number, cell: IBufferCell): boolean {
  const line = buffer.getLine(row)
  return (
    line !== undefined &&
    !line.isWrapped &&
    (startsAgentMessage(line.getCell(0, cell)) || startsShellCommand(buffer, row))
  )
}

/** Puts the nearest prompt above or below the top row there; past the last one, goes to that end of the scrollback. */
export function scrollToTerminalPrompt(terminal: Terminal, direction: 'previous' | 'next'): void {
  const buffer = terminal.buffer.active
  const cell = buffer.getNullCell()
  const step = direction === 'previous' ? -1 : 1
  let row = buffer.viewportY + step
  while (row > 0 && row < buffer.baseY && !isPromptRow(buffer, row, cell)) {
    row += step
  }
  if (row >= buffer.baseY) {
    markTerminalFollowOutput(terminal)
    terminal.scrollToBottom()
  } else {
    markTerminalPinnedViewport(terminal)
    terminal.scrollToLine(Math.max(row, 0))
  }
  syncTerminalScrollIntentFromViewport(terminal)
}
