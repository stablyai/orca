import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_REMOVE_COMMAND_SPEC: CommandSpec = {
  path: ['bot', 'remove'],
  aliases: [['bot', 'delete']],
  destructive: true,
  summary: 'Stop and remove a bot and its home folder, memory, and assignments',
  usage: 'orca bot remove --bot <name|id> [--yes] [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'bot', 'yes'],
  notes: [
    'This permanently removes the bot home, including its SOUL.md and memory, stops its home workspace, and removes its automation and group assignments.',
    'Asks for confirmation in a terminal; pass --yes to skip the prompt. JSON and non-interactive runs require --yes.',
    'The runtime refuses removal when the bot home has unsaved drafts. Worktrees assigned to the bot are retained.'
  ],
  examples: ['orca bot remove --bot ranger', 'orca bot delete --bot 2f9e... --yes --json']
}
