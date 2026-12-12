import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { BOT_NOTES } from './bot'

export const BOT_CHATS_CLOSE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'chats', 'close'],
    summary: "Close some of a bot's chats, by the ids `orca bot chats` prints; their history stays",
    usage: 'orca bot chats close <chat-id>... [--bot <name>] [--force] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'chat', 'force'],
    booleanFlags: ['force'],
    repeatableFlags: ['chat'],
    positionalArgs: ['chat'],
    variadicPositional: true,
    notes: [
      ...BOT_NOTES,
      'A closed chat leaves `orca bot chats` (--all still lists it), takes no mail, and its Runs and chat-bound automations go to the Home Chat. `orca bot chats open` brings it back with its history.',
      'Never closes a Home Chat, the chat asking, a chat answering a Slack, GitHub or Linear thread, or a chat with a turn running or queued: each is left open with the reason. A chat that still holds open items, has running workers, or has chat-bound automations is left open too, unless --force is passed; with --force its Runs and automations are handed to the Home Chat. Run from a bot chat, only that bot’s chats can be closed.',
      'Pass several ids to close them together (up to 200). The ids may carry their chat: prefix.'
    ],
    examples: [
      'orca bot chats close chat:orca_session_id:2f9e... chat:orca_session_id:7c1a... --bot ranger'
    ]
  }
]
