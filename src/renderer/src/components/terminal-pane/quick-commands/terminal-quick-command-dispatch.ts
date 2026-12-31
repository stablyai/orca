import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { useAppStore } from '@/store/index'
import type { AgentStartupShell } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import type { TerminalQuickCommand } from '#shared/terminal/quick-commands/terminal-quick-command-types'
import {
  buildTerminalQuickCommandInput,
  flattenTerminalQuickCommand,
  isTerminalAgentQuickCommand
} from '#shared/terminal/quick-commands/terminal-quick-commands'
import { recordTerminalUserInputForLeaf } from '../input/terminal-input-activity'
import type { PtyTransport } from '../pty-transport/pty-transport-types'

type QuickCommandPane = {
  leafId: string
  terminal: {
    focus: () => void
    modes: { bracketedPasteMode: boolean }
  }
}

type QuickCommandTransport = Pick<PtyTransport, 'sendInput' | 'getPtyId'>

export function sendTerminalQuickCommandToPane({
  command,
  hostPlatform,
  shellFamily,
  pane,
  tabId,
  transport
}: {
  command: TerminalQuickCommand
  hostPlatform: NodeJS.Platform | undefined
  shellFamily?: AgentStartupShell
  pane: QuickCommandPane
  tabId: string
  transport: QuickCommandTransport | null | undefined
}): boolean {
  if (isTerminalAgentQuickCommand(command)) {
    return false
  }
  if (!transport) {
    return false
  }

  const input = buildTerminalQuickCommandInput(
    flattenTerminalQuickCommand(
      command,
      hostPlatform,
      shellFamily,
      pane.terminal.modes.bracketedPasteMode
    )
  )
  const guard = globalThis.window?.api?.pty?.refuseLineSuffix
  const id =
    guard &&
    (transport.getPtyId() ??
      useAppStore.getState().terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[pane.leafId] ??
      makePaneKey(tabId, pane.leafId))
  const source = command.appendEnter ? 'submit' : /[\r\n]/.test(input) ? 'bracketed' : 'paste'
  if (id && guard?.(id, input, source)) {
    return false
  }
  const sent = transport.sendInput(input, 'driving')
  if (sent) {
    recordTerminalUserInputForLeaf(tabId, pane.leafId)
    pane.terminal.focus()
  }
  return sent
}
