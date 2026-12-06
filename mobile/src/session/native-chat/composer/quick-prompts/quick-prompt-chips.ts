import type { TerminalQuickCommand } from '../../../../../../src/shared/terminal/quick-commands/terminal-quick-command-types'
import {
  isTerminalAgentQuickCommand,
  isTerminalQuickCommandComplete
} from '../../../../../../src/shared/terminal/quick-commands/terminal-quick-commands'
import {
  quickCommandsForWorkspace,
  type QuickCommandWorkspace
} from '../../../../terminal/quick-commands/quick-commands'

export type QuickPromptChip = { id: string; label: string; prompt: string }

export function quickPromptChips(
  commands: readonly TerminalQuickCommand[],
  workspace: QuickCommandWorkspace
): QuickPromptChip[] {
  const prompts = commands
    .filter(isTerminalAgentQuickCommand)
    .filter(isTerminalQuickCommandComplete)
  const { repo, global } = quickCommandsForWorkspace(prompts, workspace)
  return [...repo, ...global].map(({ id, label, prompt }) => ({ id, label, prompt }))
}
