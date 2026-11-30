import { toast } from 'sonner'
import type { IMarker } from '@xterm/xterm'
import { translate } from '@/i18n/i18n'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { readBufferLogicalLines } from '@/lib/agent-session/context/terminal-context-text'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import { TERMINAL_SEARCH_DECORATIONS } from '../../search/terminal-search-options'
import { handleTerminalProgrammaticTextPaste } from './terminal-programmatic-text-paste'
import {
  selectAgentShellCommand,
  type AgentShellCommandInsertState
} from '../../../../../../shared/terminal/input/agent-shell-command-selection'

const SCAN_SCROLLBACK_ROWS = 800
const SOURCE_FLASH_MS = 1200
const insertStateByTerminal = new WeakMap<ManagedPane['terminal'], AgentShellCommandInsertState>()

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
  if (!pane) {
    return
  }
  const { terminal } = pane
  const buffer = terminal.buffer.active
  const firstRow =
    buffer.type === 'alternate' ? 0 : Math.max(0, buffer.baseY - SCAN_SCROLLBACK_ROWS)
  const lines = readBufferLogicalLines(buffer, firstRow, terminal.cols)
  const previous = insertStateByTerminal.get(terminal) ?? null
  const selection = selectAgentShellCommand(lines, previous)
  if (!selection) {
    toast.info(
      translate(
        'components.terminalPane.agentShellCommandInsert.none',
        'No agent ! command to insert'
      )
    )
    terminal.focus()
    return
  }
  const sourceIndex = lines.findIndex((line) => line.row === selection.row)
  const sourceHeight = (lines[sourceIndex + 1]?.row ?? buffer.length) - selection.row
  // Why: the paste is async and output may scroll; a marker follows its line. xterm marks only the normal buffer.
  const sourceMarker =
    buffer.type === 'normal'
      ? terminal.registerMarker(selection.row - (buffer.baseY + buffer.cursorY))
      : undefined
  const pasted = await handleTerminalProgrammaticTextPaste({
    detail: { tabId, text: selection.command, paneId: pane.id },
    tabId,
    getManager,
    getPaneTransports
  })
  if (!pasted) {
    sourceMarker?.dispose()
    return
  }
  const insertedCommands = new Set(
    previous?.responseKey === selection.responseKey ? previous.insertedCommands : []
  )
  insertedCommands.add(selection.command)
  insertStateByTerminal.set(terminal, { responseKey: selection.responseKey, insertedCommands })
  if (sourceMarker) {
    flashSourceLine(terminal, sourceMarker, sourceHeight)
  }
}

// Shows which line was inserted, so repeated presses visibly walk the response.
function flashSourceLine(terminal: ManagedPane['terminal'], marker: IMarker, height: number): void {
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
