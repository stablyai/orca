import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const BOT_CHATS_CLOSE_COMMAND_SPEC: CommandSpec = {
  path: ['bot', 'chats', 'close'],
  summary: 'Close chats a bot is done with; their history stays and they can be opened again',
  usage: 'orca bot chats close <chat-id>... [--bot <name>] [--drop-handoffs] [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'bot', 'chat', 'drop-handoffs'],
  booleanFlags: ['drop-handoffs'],
  positionalArgs: ['chat'],
  variadicPositional: true,
  repeatableFlags: ['chat'],
  destructive: true,
  notes: [
    'A bot lives on the computer that runs the command, in ~/.orca/bots/<folder>.',
    "Run from a bot's chat it closes that bot's own chats; --bot closes another bot's.",
    'A closed chat stops, takes no mail and leaves `orca bot chats` (--all still lists it). `orca bot chats open <chat-id>` opens it again with its history. No command deletes a chat.',
    '--drop-handoffs stops waiting for direct handoffs this chat sent that the other bot read but never answered. It leaves the work with that bot and wakes nobody. Unread handoffs, delegated chains, item requests and questions still block closing. A late reply can be refused while the chat is closed.',
    'A chat that answers Slack or another app only loses its tab: it still answers there and stays in `orca bot chats`. It stays open when its tab is pinned or it has work to continue after a restart.',
    'Left open, each with the reason: a Home Chat, the chat you run this from, a chat that is working or waits for an answer, one with open items, workers, unread mail or an automation, a group chat, one someone is looking at, and a teammate’s chat.',
    'Takes up to 100 ids at once, as `orca bot chats` prints them. To close all old chats, take the ids from `orca bot chats --json` by lastActivityAt and pass them on: what must stay open does.'
  ],
  examples: [
    'orca bot chats close chat:orca_session_id:2f9e... --bot ranger',
    "orca bot chats --bot ranger --json | jq -r '.result.chats[] | select(.lastActivityAt < (now - 7*86400)*1000) | .id' | xargs -r -n 100 orca bot chats close --bot ranger"
  ]
}
