import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const BOT_CHATS_DELETE_COMMAND_SPEC: CommandSpec = {
  path: ['bot', 'chats', 'delete'],
  destructive: true,
  summary: "Permanently delete one of this bot's inactive side chats with the owner's permission",
  usage: 'orca bot chats delete <chat-id> [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'chat'],
  positionalArgs: ['chat'],
  notes: [
    'Run in a bot chat on its own host. Use the exact id from `orca bot chats --all`.',
    'The owner must turn on Allow chat deletion in the bot’s settings. This cannot be undone; `orca bot chats close` keeps the chat.'
  ]
}
