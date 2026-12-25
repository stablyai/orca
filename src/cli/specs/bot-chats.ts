import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_NOTES = [
  'A bot lives on the computer that runs the command, in ~/.orca/bots/<name>.'
]

/** Commands that act on one of a bot's chats, by the id `orca bot chats` prints. */
export const BOT_CHATS_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'chats', 'open'],
    summary: "Open one of a bot's chats in its tab bar, by the id `orca bot chats` prints",
    usage: 'orca bot chats open <chat-id> [--bot <name>] [--focus] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'chat', 'focus'],
    positionalArgs: ['chat'],
    notes: [
      ...BOT_NOTES,
      "Gives a chat its tab in the bot's home again, with its history. That works for a running chat that is not shown (an Orca restart can drop its tab) and for most closed chats, such as a task chat Orca closed once its task finished. --focus also makes it the active tab in the host's Orca window.",
      'The id may carry its chat: prefix. `orca bot chats --all` lists closed chats with their ids.'
    ],
    examples: ['orca bot chats open chat:orca_session_id:2f9e... --bot ranger --focus']
  },
  {
    path: ['bot', 'chats', 'rename'],
    summary: "Rename one of a bot's chats, by the id `orca bot chats` prints",
    usage: "orca bot chats rename <chat-id> --title '<new title>' [--bot <name>] [--json]",
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'chat', 'title'],
    positionalArgs: ['chat'],
    notes: [
      ...BOT_NOTES,
      "Run from a bot's chat it renames that bot's own chats, the one you are in included; --bot names another bot's. The title shows at once in the tab bar, the bot's chat list and `orca bot chats`, as a rename in Orca does.",
      'The id may carry its chat: prefix. Closed chats can be renamed too; `orca bot chats --all` lists them.'
    ],
    examples: [
      "orca bot chats rename chat:orca_session_id:2f9e... --title 'agente-ceo: React migration'"
    ]
  }
]
