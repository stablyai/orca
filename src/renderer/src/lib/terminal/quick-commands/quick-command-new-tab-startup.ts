import { flattenTerminalQuickCommand } from '../../../../../shared/terminal/quick-commands/terminal-quick-commands'
import type { TerminalCommandQuickCommand } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-types'

/**
 * The startup a non-agent Quick Command hands a fresh terminal tab.
 *
 * With Append Enter on, the command runs at shell startup as it always has. With it off,
 * the tab uses renderer paste delivery: the window pastes the flattened text once the
 * shell is ready and leaves it at the prompt for editing instead of submitting it.
 */
export type QuickCommandNewTabStartup = {
  command: string
  delivery?: 'terminal-paste'
  appendEnter?: boolean
}

export function buildQuickCommandNewTabStartup(
  command: TerminalCommandQuickCommand
): QuickCommandNewTabStartup {
  const flattened = flattenTerminalQuickCommand(command)
  return command.appendEnter
    ? { command: flattened.command }
    : { command: flattened.command, delivery: 'terminal-paste', appendEnter: false }
}
