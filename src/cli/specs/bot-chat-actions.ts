import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_NOTES = [
  'A bot lives on the computer that runs the command, in ~/.orca/bots/<name>.'
]

export const BOT_CHAT_ACTIONS: CommandSpec[] = [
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
    path: ['bot', 'chats', 'delete'],
    destructive: true,
    summary: "Permanently delete one of this bot's inactive side chats with the owner's permission",
    usage: 'orca bot chats delete <chat-id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'chat'],
    positionalArgs: ['chat'],
    notes: [
      'Run in a bot chat on its own host. Use the exact id from `orca bot chats --all`.',
      'The owner must turn on Allow chat deletion in the bot’s settings. This cannot be undone.'
    ]
  }
]
