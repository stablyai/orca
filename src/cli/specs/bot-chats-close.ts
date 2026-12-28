import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const BOT_CHATS_CLOSE_COMMAND_SPEC: CommandSpec = {
  path: ['bot', 'chats', 'close'],
  summary: 'Close chats a bot is done with; their history stays and they can be opened again',
  usage: 'orca bot chats close <chat-id>... [--bot <name>] [--allow-connector] [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'bot', 'chat', 'allow-connector'],
  booleanFlags: ['allow-connector'],
  positionalArgs: ['chat'],
  variadicPositional: true,
  repeatableFlags: ['chat'],
  destructive: true,
  notes: [
    'A bot lives on the computer that runs the command, in ~/.orca/bots/<folder>.',
    "Run from a bot's chat it closes that bot's own chats; --bot closes another bot's.",
    'A closed chat stops, takes no mail and leaves `orca bot chats` (--all still lists it). `orca bot chats open <chat-id>` opens it again with its history. No command deletes a chat.',
    'Left open, each with the reason: a Home Chat, the chat you run this from, a chat that is working or waits for an answer, one with open items, workers, unread mail or an automation, one that answers Slack or another app, a group chat, one someone is looking at, and a teammate’s chat.',
    'Pass --allow-connector to explicitly close an idle owner side chat bound to an external conversation (such as Slack, GitHub, or Linear). Its link and history stay intact, and a future accepted inbound message reopens the same chat and brings back its tab.',
    'Takes up to 100 ids at once, as `orca bot chats` prints them. To close all old chats, take the ids from `orca bot chats --json` by lastActivityAt and pass them on: what must stay open does.'
  ],
  examples: [
    'orca bot chats close chat:orca_session_id:2f9e... --bot ranger',
    'orca bot chats close chat:orca_session_id:2f9e... --bot ranger --allow-connector',
    "orca bot chats --bot ranger --json | jq -r '.result.chats[] | select(.lastActivityAt < (now - 7*86400)*1000) | .id' | xargs -r -n 100 orca bot chats close --bot ranger"
  ]
}
