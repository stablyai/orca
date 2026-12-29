import type { AgentStartupShell } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import type { TerminalQuickCommand } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import {
  buildTerminalQuickCommandInput,
  flattenTerminalQuickCommand,
  isTerminalAgentQuickCommand
} from '../../../../../shared/terminal/quick-commands/terminal-quick-commands'
import { recordTerminalUserInputForLeaf } from '../input/terminal-input-activity'
import type { PtyTransport } from '../pty-transport/pty-transport-types'

type QuickCommandPane = {
  leafId: string
  terminal: {
    focus: () => void
    modes: { bracketedPasteMode: boolean }
  }
}

type QuickCommandTransport = Pick<PtyTransport, 'sendInput'>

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

  const sent = transport.sendInput(
    buildTerminalQuickCommandInput(
      flattenTerminalQuickCommand(
        command,
        hostPlatform,
        shellFamily,
        pane.terminal.modes.bracketedPasteMode ? 'paste' : 'typed'
      )
    ),
    'driving'
  )
  if (sent) {
    recordTerminalUserInputForLeaf(tabId, pane.leafId)
    pane.terminal.focus()
  }
  return sent
}
