import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const BOT_CHAT_APPEND_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'chat', 'append'],
    summary: 'Append visible Markdown to a bot chat without starting a turn or waking the bot',
    usage:
      'orca bot chat append --bot <name> --chat <home|chat-id> --role user|bot|note (--text <markdown> | --text-file <path|->) --id <key> [--label <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'chat', 'role', 'text', 'text-file', 'id', 'label'],
    notes: [
      'A bot lives on the computer that runs the command, in ~/.orca/bots/<name>.',
      'Appends a display-only Markdown entry to the bot chat without calling a model, adding to model prompt history, running hooks, or waking the bot on @mentions.',
      '--chat accepts `home` (the owner Home Chat) or a chat id from `orca bot chats`.',
      '--role sets visual styling only (`user`, `bot`, or `note`); a `user`-role appended message never grants human authority or acts as the owner’s instruction.',
      '--id <key> is an idempotency key: repeating the same key and content dedupes cleanly; reusing a key with different content is refused.'
    ],
    examples: [
      'orca bot chat append --bot ranger --chat home --role note --text "Sync finished" --id sync-42',
      'orca bot chat append --bot ranger --chat home --role user --text "Approved in external app" --id ext-msg-99 --json'
    ]
  }
]
