import { toast } from 'sonner'
import type { IBuffer, IMarker } from '@xterm/xterm'
import { translate } from '@/i18n/i18n'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { readBufferLogicalLines } from '@/lib/agent-session/context/terminal-context-text'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import { TERMINAL_SEARCH_DECORATIONS } from '../../search/terminal-search-options'
import { handleTerminalProgrammaticTextPaste } from './terminal-programmatic-text-paste'
import {
  findLatestAgentShellCommandResponse,
  nextAgentShellCommand,
  type AgentShellCommandResponse
} from '../../../../../../shared/terminal/input/agent-shell-command-selection'

type Terminal = ManagedPane['terminal']

type InsertState = {
  boundaryText: string | null
  // Why: a marker follows its line when scrollback trims; alternate buffers have none, so the row is kept.
  boundaryMarker: IMarker | undefined
  boundaryRow: number | null
  insertedCommands: Set<string>
}

const SCAN_SCROLLBACK_ROWS = 800
const SOURCE_FLASH_MS = 1200
const insertStateByTerminal = new WeakMap<Terminal, InsertState>()
const insertingTerminals = new WeakSet<Terminal>()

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
  const lines = readBufferLogicalLines(buffer, scanStartRow(buffer), terminal.cols)
  const response = findLatestAgentShellCommandResponse(lines)
  const state = response ? resolveInsertState(terminal, buffer, response) : null
  const next = response && state ? nextAgentShellCommand(response, state.insertedCommands) : null
  if (!next || !state) {
    toast.info(
      translate(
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

// Starts at a logical line's first row so a wrapped tail like `… ! foo` never reads as a `! cmd` line.
function scanStartRow(buffer: IBuffer): number {
  if (buffer.type === 'alternate') {
    return 0
  }
  let row = Math.max(0, buffer.baseY - SCAN_SCROLLBACK_ROWS)
  while (row > 0 && buffer.getLine(row)?.isWrapped) {
    row--
  }
  return row
}

// Keeps the inserted history while the same response is in view; a new response starts over.
function resolveInsertState(
  terminal: Terminal,
  buffer: IBuffer,
  response: AgentShellCommandResponse
): InsertState {
  const previous = insertStateByTerminal.get(terminal)
  const boundary = response.boundary
  if (previous && isSameResponse(previous, response)) {
    return previous
  }
  previous?.boundaryMarker?.dispose()
  const next: InsertState = {
    boundaryText: boundary?.text ?? null,
    boundaryMarker: boundary ? markRow(terminal, buffer, boundary.row) : undefined,
    boundaryRow: boundary?.row ?? null,
    insertedCommands: new Set()
  }
  insertStateByTerminal.set(terminal, next)
  return next
}

function isSameResponse(state: InsertState, response: AgentShellCommandResponse): boolean {
  const boundary = response.boundary
  if (!boundary) {
    return state.boundaryText === null
  }
  if (state.boundaryText !== boundary.text) {
    return false
  }
  if (state.boundaryMarker) {
    return !state.boundaryMarker.isDisposed && state.boundaryMarker.line === boundary.row
  }
  return state.boundaryRow === boundary.row
}

function markRow(terminal: Terminal, buffer: IBuffer, row: number): IMarker | undefined {
  return buffer.type === 'normal'
    ? terminal.registerMarker(row - (buffer.baseY + buffer.cursorY))
    : undefined
}

// Shows which line was inserted, so repeated presses visibly walk the response.
function flashSourceLine(terminal: Terminal, marker: IMarker, height: number): void {
  const decoration = terminal.registerDecoration({
    marker,
    width: terminal.cols,
    height: Math.max(1, height),
    backgroundColor: TERMINAL_SEARCH_DECORATIONS.matchBackground,
    layer: 'bottom'
  })
  window.setTimeout(() => {
    decoration?.dispose()
    marker.dispose()
  }, SOURCE_FLASH_MS)
}
