import type { IBuffer, IBufferCell, IMarker, Terminal } from '@xterm/xterm'
import {
  markTerminalFollowOutput,
  markTerminalPinnedViewport,
  syncTerminalScrollIntentFromViewport
} from '@/lib/pane-manager/terminal-scroll/terminal-scroll-intent'

const MAX_SHELL_PROMPTS = 2_000

/**
 * Lines where a shell command was typed, oldest first.
 * Why text, not xterm markers: a tab left hidden is unmounted and later repainted from a snapshot, which keeps the
 * rows but no markers. Shared by all panes, because the same line is a prompt in any of them.
 */
const shellPrompts = new Set<string>()

/** The whole line that starts at this row, without spaces: where a long line wraps depends on the pane's width. */
function readLine(buffer: IBuffer, row: number): string {
  let text = buffer.getLine(row)?.translateToString(true) ?? ''
  for (let next = row + 1; buffer.getLine(next)?.isWrapped; next += 1) {
    text += buffer.getLine(next)?.translateToString(true) ?? ''
  }
  return text.replace(/\s+/g, '')
}

function rememberShellPrompt(buffer: IBuffer, promptStart: IMarker | undefined): void {
  const cursorRow = buffer.baseY + buffer.cursorY
  let row = promptStart && !promptStart.isDisposed ? promptStart.line : -1
  if (row < 0 || row > cursorRow) {
    // The prompt was painted without its mark (Ctrl+L, a restored tab), so take the command above the output. That is
    // its last row if zsh broke a long command itself.
    row = cursorRow - 1
    while (buffer.getLine(row)?.isWrapped) {
      row -= 1
    }
  }
  // Some prompts begin with a blank row.
  while (row < cursorRow && !readLine(buffer, row)) {
    row += 1
  }
  const text = readLine(buffer, row)
  if (!text) {
    return
  }
  shellPrompts.delete(text)
  shellPrompts.add(text)
  if (shellPrompts.size > MAX_SHELL_PROMPTS) {
    shellPrompts.delete(shellPrompts.values().next().value ?? '')
  }
}

/** Takes the shell's OSC 133 marks: A begins a prompt, C begins the output of the command typed at it. */
export function createShellPromptTracker(terminal: Terminal): (payload: string) => void {
  let promptStart: IMarker | undefined
  return (payload) => {
    const mark = payload.split(';', 1)[0]
    if ((mark !== 'A' && mark !== 'C') || terminal.buffer.active.type !== 'normal') {
      return
    }
    if (mark === 'C') {
      rememberShellPrompt(terminal.buffer.active, promptStart)
    }
    promptStart?.dispose()
    promptStart = mark === 'A' ? terminal.registerMarker(0) : undefined
  }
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
    (startsAgentMessage(line.getCell(0, cell)) || shellPrompts.has(readLine(buffer, row)))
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
