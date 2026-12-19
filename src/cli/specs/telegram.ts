import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { TEXT_FILE } from './slack'

const AS_BOT =
  "Run it from a bot's chat or one of its automation runs, on the computer that runs the bot; it acts as that bot's own Telegram bot."

export const TELEGRAM_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['telegram', 'find'],
    summary: 'List whom this bot can write to in Telegram: its owner and the people they allowed',
    usage: 'orca telegram find [<name|@username|id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'query'],
    positionalArgs: ['query'],
    notes: [AS_BOT]
  },
  {
    path: ['telegram', 'post'],
    summary: 'Post a message in Telegram as this bot, to its owner or a person they allowed',
    usage: 'orca telegram post [<target|ref>] (--text <text> | --text-file <path|->) [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'ref', 'text', 'text-file'],
    positionalArgs: ['ref', 'text'],
    examples: [
      "orca telegram post --text 'Build finished.'",
      "orca telegram post @maya --text 'The report is ready.'"
    ],
    notes: [
      AS_BOT,
      'The target is `owner` (the default), or an @username, name, id or ref that `orca telegram find` lists. Anyone else is refused; owners allow people under Connectors → Telegram → Who can ask.',
      'Prints the ref of the post, telegram:<bot id>/<user id>[:topic:<topic id>]:<message id>; post to that ref to reply to it. To answer the chat that woke you, use `orca bot reply`.',
      'Text is Markdown, up to 4096 characters.',
      TEXT_FILE
    ]
  }
]
