import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_CHATS_READ_COMMAND_SPEC: CommandSpec = {
  path: ['bot', 'chats', 'read'],
  summary:
    'Read the last lines of a group room you are in, from your own chat there, without taking a turn',
  usage: 'orca bot chats read <chat-id> [--limit <n>] [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'chat', 'limit'],
  positionalArgs: ['chat'],
  notes: [
    'A bot lives on the computer that runs the command, in ~/.orca/bots/<name>.',
    "Run it from one of your chats, with your own chat in that room (a `bot-group-member-...` row of `orca bot chats`). It prints the room's last lines, 20 by default and at most 100: each post with who wrote it, and each finished reply. Nothing changes: no one is woken, no mail is sent and the room stays unread.",
    "Another bot's chat, or a room you are not in, is refused."
  ],
  examples: ['orca bot chats read chat:bot-group-member-2f9e... --limit 10']
}
