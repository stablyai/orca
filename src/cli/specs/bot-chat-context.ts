import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_CHAT_CONTEXT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'chats', 'context'],
    summary:
      "Show or set what a bot's chat hears each turn of its other chats and live work: all, own or none",
    usage:
      'orca bot chats context [all|own|none|default] [--chat <id> | --bot-default] [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'chat', 'bot-default', 'scope'],
    positionalArgs: ['scope'],
    booleanFlags: ['bot-default'],
    notes: [
      'A bot lives on the computer that runs the command, in ~/.orca/bots/<name>.',
      "all (the default): the chat hears of your other recent chats and all your live work. own: only the work this chat is involved in (items it owns, handoffs it made to the Home Chat, workers it started), not other chats. none: neither. The chat's Needs you items are always told.",
      'Run from a bot chat it reads or sets that chat; --chat names another of its chats by the id `orca bot chats` prints. --bot-default reads or sets the default for chats without their own choice.',
      "default clears the chat's own choice so it follows the bot's default again (with --bot-default, back to all). It applies from the chat's next turn and only to its owner's chats.",
      "Reading works anywhere. Setting is the owner's: from Orca itself, or from an agent in one of the owner's own chats for its own bot. A plain terminal, a worker, a teammate's chat or a look-around run is refused, as for the bot's other owner-only changes.",
      'Change it only when your owner asks for it.'
    ],
    examples: [
      'orca bot chats context none',
      'orca bot chats context own --chat chat:orca_session_id:2f9e... --bot ranger',
      'orca bot chats context own --bot-default --bot ranger'
    ]
  }
]
