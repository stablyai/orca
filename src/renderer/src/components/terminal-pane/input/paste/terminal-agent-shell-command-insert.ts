import { toast } from 'sonner'
import type { IBuffer, IBufferCell, IMarker } from '@xterm/xterm'
import { translate } from '@/i18n/i18n'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { readBufferLogicalLines } from '@/lib/agent-session/context/terminal-context-text'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import { TERMINAL_SEARCH_DECORATIONS } from '../../search/terminal-search-options'
import { handleTerminalProgrammaticTextPaste } from './terminal-programmatic-text-paste'
import {
  findLatestAgentShellCommandResponse,
  isSameAgentShellReply,
  nextAgentShellCommand,
  parseAgentShellCommandLine,
  type AgentShellCommandResponse,
  type AgentShellReplyAnchor,
  type TerminalTextLine
} from '#shared/terminal/input/agent-shell-command-selection'

type Terminal = ManagedPane['terminal']

type InsertState = {
  bufferType: IBuffer['type']
  boundary: TerminalTextLine | null
  // Why: a marker follows its line through scrolling and trimming; alternate buffers have none, so only the text is compared.
  boundaryMarker: IMarker | undefined
  insertedCommands: Set<string>
}

const SOURCE_FLASH_MS = 1200
const SOURCE_FLASH_FOREGROUND = '#ffffff'
const insertStateByTerminal = new WeakMap<Terminal, InsertState>()
const insertingTerminals = new WeakSet<Terminal>()
const clearSourceFlashByTerminal = new WeakMap<Terminal, () => void>()

/** Pastes the agent's next suggested `! cmd` into the pane's prompt without pressing Enter. */
export async function insertAgentShellCommand({
  pane,
  tabId,
  getManager,
  getPaneTransports
}: {
  pane: ManagedPane | null
  tabId: string
  getManager: () => PaneManager | null
  getPaneTransports: () => Map<number, PtyTransport>
}): Promise<void> {
  // Why: a second press during the async paste would pick the same command again.
  if (!pane || insertingTerminals.has(pane.terminal)) {
    return
  }
  const { terminal } = pane
  const buffer = terminal.buffer.active
  // Why: the whole buffer, so a reply's user turn is found however long the reply is; it runs only on a press.
  const lines = readBufferLogicalLines(buffer, firstLogicalLineRow(buffer), terminal.cols).map(
    (line) =>
      isProseAfterInlineCode(buffer, line, terminal.cols)
        ? { ...line, text: line.text.replace('!', '') }
        : line
  )
  const response = findLatestAgentShellCommandResponse(lines)
  const state = response ? resolveInsertState(terminal, buffer, response) : null
  const next = response && state ? nextAgentShellCommand(response, state.insertedCommands) : null
  if (!next || !state) {
    toast.info(
      response
        ? translate(
            'components.terminalPane.agentShellCommandInsert.allInserted',
            'All ! commands from this reply were already inserted'
          )
        : translate(
            'components.terminalPane.agentShellCommandInsert.none',
            'No agent ! command to insert'
          )
    )
    terminal.focus()
    return
  }
  const sourceIndex = lines.findIndex((line) => line.row === next.row)
  const sourceHeight = (lines[sourceIndex + 1]?.row ?? buffer.length) - next.row
  // Why: the paste is async and output may scroll; a marker follows its line. xterm marks only the normal buffer.
  const sourceMarker = markRow(terminal, buffer, next.row)
  insertingTerminals.add(terminal)
  try {
    const pasted = await handleTerminalProgrammaticTextPaste({
      detail: { tabId, text: next.command, paneId: pane.id },
      tabId,
      getManager,
      getPaneTransports
    })
    if (!pasted) {
      sourceMarker?.dispose()
      toast.error(
        translate(
          'components.terminalPane.agentShellCommandInsert.failed',
          "Couldn't insert the agent ! command"
        )
      )
      terminal.focus()
      return
    }
  } finally {
    insertingTerminals.delete(terminal)
  }
  state.insertedCommands.add(next.command)
  if (sourceMarker) {
    flashSourceLine(terminal, sourceMarker, sourceHeight)
  }
}

// Skips a wrapped tail left at the top by trimming, so `… ! foo` never reads as a `! cmd` line.
function firstLogicalLineRow(buffer: IBuffer): number {
  let row = 0
  while (row < buffer.length && buffer.getLine(row)?.isWrapped) {
    row++
  }
  return row
}

// Why: TUIs drop the backticks of "`! cmd` prints b", so only the color shows that the command ended before the line did.
function isProseAfterInlineCode(
  buffer: IBuffer,
  { row, text }: TerminalTextLine,
  cols: number
): boolean {
  if (parseAgentShellCommandLine(text) === null) {
    return false
  }
  let endRow = row
  while (buffer.getLine(endRow + 1)?.isWrapped) {
    endRow++
  }
  const end = buffer.getLine(endRow)
  let last: IBufferCell | undefined
  // Why: alternate-buffer lines keep stale cells past the visible columns after a shrink.
  for (let col = 0; end && col < Math.min(end.length, cols); col++) {
    const cell = end.getCell(col)
    last = cell?.getChars().trim() ? cell : last
  }
  const first = buffer.getLine(row)?.getCell(text.indexOf('!'))
  return first?.isFgDefault() === false && last?.isFgDefault() === true
}

// Keeps the inserted history while the same reply is newest; a new reply starts over.
function resolveInsertState(
  terminal: Terminal,
  buffer: IBuffer,
  response: AgentShellCommandResponse
): InsertState {
  const previous = insertStateByTerminal.get(terminal)
  if (
    previous &&
    isSameAgentShellReply(rememberedReply(previous), buffer.type, response.boundary)
  ) {
    return previous
  }
  previous?.boundaryMarker?.dispose()
  const next: InsertState = {
    bufferType: buffer.type,
    boundary: response.boundary,
    boundaryMarker: response.boundary
      ? markRow(terminal, buffer, response.boundary.row)
      : undefined,
    insertedCommands: new Set()
  }
  insertStateByTerminal.set(terminal, next)
  return next
}

function rememberedReply(state: InsertState): AgentShellReplyAnchor {
  const { bufferType, boundary, boundaryMarker } = state
  if (!boundary || !boundaryMarker) {
    return { bufferType, boundary }
  }
  return {
    bufferType,
    boundary: boundaryMarker.isDisposed ? 'gone' : { row: boundaryMarker.line, text: boundary.text }
  }
}

function markRow(terminal: Terminal, buffer: IBuffer, row: number): IMarker | undefined {
  return buffer.type === 'normal'
    ? terminal.registerMarker(row - (buffer.baseY + buffer.cursorY))
    : undefined
}

// Shows which line was inserted, so repeated presses visibly walk the response.
function flashSourceLine(terminal: Terminal, marker: IMarker, height: number): void {
  clearSourceFlashByTerminal.get(terminal)?.()
  const decoration = terminal.registerDecoration({
    marker,
    width: terminal.cols,
    height: Math.max(1, height),
    backgroundColor: TERMINAL_SEARCH_DECORATIONS.matchBackground,
    // Why: a light theme's dark text is unreadable on the highlight.
    foregroundColor: SOURCE_FLASH_FOREGROUND,
    layer: 'bottom'
  })
  const clear = (): void => {
    decoration?.dispose()
    marker.dispose()
  }
  clearSourceFlashByTerminal.set(terminal, clear)
  window.setTimeout(clear, SOURCE_FLASH_MS)
}
