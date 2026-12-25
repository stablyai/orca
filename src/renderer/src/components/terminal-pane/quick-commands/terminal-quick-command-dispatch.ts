import type { TerminalQuickCommand } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import {
  buildTerminalQuickCommandInput,
  isTerminalAgentQuickCommand
} from '../../../../../shared/terminal/quick-commands/terminal-quick-commands'
import { joinStartupCommandLines } from '../../../../../shared/shell/launch/startup-command-submission'
import { wrapTerminalBracketedPasteText } from '../../../../../shared/terminal/input/terminal-bracketed-paste-text'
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
  pane,
  tabId,
  transport
}: {
  command: TerminalQuickCommand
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

  const text =
    /[\r\n]/.test(command.command) && pane.terminal.modes.bracketedPasteMode
      ? wrapTerminalBracketedPasteText(command.command)
      : joinStartupCommandLines(command.command)
  const sent = transport.sendInput(
    buildTerminalQuickCommandInput({ ...command, command: text }),
    'driving'
  )
  if (sent) {
    recordTerminalUserInputForLeaf(tabId, pane.leafId)
    pane.terminal.focus()
  }
  return sent
}
