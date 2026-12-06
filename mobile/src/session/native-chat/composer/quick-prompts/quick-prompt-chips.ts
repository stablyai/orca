import type { TerminalQuickCommand } from '../../../../../../src/shared/terminal/quick-commands/terminal-quick-command-types'
import {
  isTerminalAgentQuickCommand,
  isTerminalQuickCommandComplete
} from '../../../../../../src/shared/terminal/quick-commands/terminal-quick-commands'
import { quickCommandsForRepo } from '../../../../terminal/quick-commands/quick-commands'

export type QuickPromptChip = { id: string; label: string; prompt: string }

export function quickPromptChips(
  commands: readonly TerminalQuickCommand[],
  repoId: string | null
): QuickPromptChip[] {
  const prompts = commands
    .filter(isTerminalAgentQuickCommand)
    .filter(isTerminalQuickCommandComplete)
  const { repo, global } = quickCommandsForRepo(prompts, repoId)
  return [...repo, ...global].map(({ id, label, prompt }) => ({ id, label, prompt }))
}
