import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'
import { BOT_NOTES } from './bot'

// A bot's chats: list them, open one, close one it is done with.
export const BOT_CHAT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'chats'],
    summary:
      "List a bot's chats: each one's id, title, last activity, and what it was last asked and said",
    usage: 'orca bot chats [--bot <name>] [--all] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'all'],
    notes: [
      ...BOT_NOTES,
      "Run from a bot's chat it lists that bot's own chats, this one marked; --bot lists another bot's. Each row starts with the chat's id, the only thing --chat takes; the title only helps match your owner's words.",
      'Closed chats, such as earlier Home Chats and chats Orca closed once finished or quiet, take no mail and are hidden; --all shows them too. `orca bot chats close <chat-id>` closes one you are done with.',
      '`orca orchestration send --to bot:<name> --chat <id> --type question|handoff` mails that chat instead of the Home Chat, and its answer comes back to you the same way. Your own other chats take mail too, --chat new starts a new one titled from --subject, and with no --chat it lands in the Home Chat; only the chat you send from is refused.'
    ]
  },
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
    path: ['bot', 'chats', 'close'],
    summary:
      "Close one of a bot's finished chats: it stops and leaves `orca bot chats`, history kept",
    usage: 'orca bot chats close <chat-id> [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'chat'],
    positionalArgs: ['chat'],
    notes: [
      ...BOT_NOTES,
      '`orca bot chats open <chat-id>` brings it back. Its open Runs go to the Home Chat, as when Orca closes a finished chat. A Home Chat, a group room’s chat, a chat open in a tab and a chat still working are refused.'
    ],
    examples: ['orca bot chats close chat:orca_session_id:2f9e... --bot ranger']
  }
]
