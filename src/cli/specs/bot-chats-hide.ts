import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const BOT_CHATS_HIDE_COMMAND_SPEC: CommandSpec = {
  path: ['bot', 'chats', 'hide'],
  summary:
    'Hide idle bot side chats into the collapsible Hidden shelf; they stay live and auto-resurface on activity',
  usage: 'orca bot chats hide <chat-id>... [--bot <name>] [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'bot', 'chat'],
  positionalArgs: ['chat'],
  variadicPositional: true,
  repeatableFlags: ['chat'],
  notes: [
    'A bot lives on the computer that runs the command, in ~/.orca/bots/<folder>.',
    "Run from a bot's chat it hides that bot's own chats; --bot hides another bot's.",
    'Unlike `orca bot chats close`, a hidden chat stays live: it still receives orchestration mail, scheduled automations, connector messages, and worker reports, and automatically resurfaces when new activity arrives.',
    'Refused for Home Chats, closed chats, workers, group chats, and chats that are currently working or have running workers.'
  ],
  examples: ['orca bot chats hide chat:orca_session_id:2f9e... --bot ranger']
}

export const BOT_CHATS_UNHIDE_COMMAND_SPEC: CommandSpec = {
  path: ['bot', 'chats', 'unhide'],
  summary: 'Unhide parked bot side chats back into the visible chat list',
  usage: 'orca bot chats unhide <chat-id>... [--bot <name>] [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'bot', 'chat'],
  positionalArgs: ['chat'],
  variadicPositional: true,
  repeatableFlags: ['chat'],
  notes: [
    'A bot lives on the computer that runs the command, in ~/.orca/bots/<folder>.',
    "Run from a bot's chat it unhides that bot's own chats; --bot unhides another bot's."
  ],
  examples: ['orca bot chats unhide chat:orca_session_id:2f9e... --bot ranger']
}
