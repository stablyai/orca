import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { CHAT_TEXT_FILE_NOTE, CHAT_WOKEN_NOTE } from '../chat-apps/chat-app-spec'

const AS_BOT =
  "For chat apps that a plugin connects; `orca bot connectors` lists them. Run it from a bot's chat or one of its automation runs; it acts as that bot."

/** Hidden while chat apps of plugins are a trial: a released Orca has none. */
export const CHAT_APP_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['chat-app', 'find'],
    hidden: true,
    summary: 'List people and groups of a chat app that this bot can write to',
    usage: 'orca chat-app find [<name>] [--workspace <ref>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'query', 'workspace'],
    positionalArgs: ['query'],
    notes: [
      AS_BOT,
      'Lists the owner, people on Who can ask, and groups the bot has seen that its owner is in or that are on Who can ask, as far as whoever asked is in them.'
    ]
  },
  {
    path: ['chat-app', 'post'],
    hidden: true,
    summary: 'Write first in a chat app: to the owner, an allowed person or a group',
    usage: 'orca chat-app post <ref|owner|name> (<text> | --text-file <path|->) [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'ref', 'text', 'text-file'],
    positionalArgs: ['ref', 'text'],
    notes: [
      AS_BOT,
      `A place is \`owner\`, an exact name, or a ref from \`orca chat-app find\` or \`post\`. The ref of a message replies to it. ${CHAT_WOKEN_NOTE}`,
      'Text is Markdown; a long one goes out as several messages.',
      CHAT_TEXT_FILE_NOTE
    ]
  }
]
