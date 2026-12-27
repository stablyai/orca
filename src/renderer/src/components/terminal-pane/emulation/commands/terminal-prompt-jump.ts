import type { IBuffer, IBufferCell, IDisposable, IMarker, Terminal } from '@xterm/xterm'
import {
  markTerminalFollowOutput,
  markTerminalPinnedViewport,
  syncTerminalScrollIntentFromViewport
} from '@/lib/pane-manager/terminal-scroll/terminal-scroll-intent'

const MAX_COMMANDS = 1_000
/** Also bounds what one terminal's output can make the window keep; a longer command is matched by its start. */
const MAX_TEXT_LENGTH = 1_000

/**
 * Shell prompts with the command typed at them, oldest first, each as `<first line> <all lines>`; neither part has
 * spaces. A prompt can take several lines, and an empty one starts with the same line, so that line alone does not make
 * a match. The same command can start with another line, because zsh breaks a long one at the pane's width.
 * Why text, not xterm markers: a tab left hidden is unmounted and later repainted from a snapshot, which keeps the
 * rows but no markers. Shared by all panes, because the same text is a prompt in any of them.
 */
const shellCommands = new Set<string>()

/** Without spaces, because where a long line wraps, and so which spaces end a row, depends on the pane's width. */
function readRows(buffer: IBuffer, first: number, last: number): string {
  let text = ''
  for (let row = first; row <= last && text.length < MAX_TEXT_LENGTH; row += 1) {
    text += buffer.getLine(row)?.translateToString(true).replace(/\s+/g, '') ?? ''
  }
  return text.slice(0, MAX_TEXT_LENGTH)
}

/** The whole line that starts at this row. */
function readLine(buffer: IBuffer, row: number): string {
  let last = row
  while (buffer.getLine(last + 1)?.isWrapped) {
    last += 1
  }
  return readRows(buffer, row, last)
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
  while (row < cursorRow && !readRows(buffer, row, row)) {
    row += 1
  }
  const text = readRows(buffer, row, cursorRow)
  // PowerShell reports an empty Enter as a command too. OMP marks its messages with nothing after B, on the same row.
  // A text cut at the limit can't show whether anything was typed.
  const isEmpty = text === emptyPrompt && text.length < MAX_TEXT_LENGTH && buffer.cursorX === 0
  if (!text || isEmpty) {
    return
  }
  const command = `${readLine(buffer, row)} ${text}`
  shellCommands.delete(command)
  shellCommands.add(command)
  if (shellCommands.size > MAX_COMMANDS) {
    shellCommands.delete(shellCommands.values().next().value ?? '')
  }
}

function groupCommandsByFirstLine(): Map<string, string[]> {
  const commands = new Map<string, string[]>()
  for (const command of shellCommands) {
    const [firstLine, text] = command.split(' ')
    const sameStart = commands.get(firstLine)
    if (sameStart) {
      sameStart.push(text)
    } else {
      commands.set(firstLine, [text])
    }
  }
  return commands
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

/** Puts the nearest prompt above or below the top row there; past the last one, goes to that end of the scrollback. */
export function scrollToTerminalPrompt(terminal: Terminal, direction: 'previous' | 'next'): void {
  const buffer = terminal.buffer.active
  const cell = buffer.getNullCell()
  const commands = groupCommandsByFirstLine()
  const isPrompt = (row: number): boolean => {
    const line = buffer.getLine(row)
    if (!line || line.isWrapped) {
      return false
    }
    if (startsAgentMessage(line.getCell(0, cell))) {
      return true
    }
    const candidates = commands.get(readLine(buffer, row))
    if (!candidates) {
      return false
    }
    const text = readRows(buffer, row, buffer.length - 1)
    return candidates.some((command) => text.startsWith(command))
  }
  const step = direction === 'previous' ? -1 : 1
  let row = buffer.viewportY + step
  while (row > 0 && row < buffer.baseY && !isPrompt(row)) {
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
