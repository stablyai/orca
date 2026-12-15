import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { TEXT_FILE } from './slack'

export const BOT_POST_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'post'],
    summary:
      "Post a message to this bot's owner in their paired Feishu/Lark, Telegram or iMessage DM",
    usage:
      'orca bot post --to owner[:feishu|lark|telegram|imessage] (--text <text> | --text-file <path|->) [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'to', 'text', 'text-file', 'bot'],
    notes: [
      'Run from a bot’s chat, or name the bot with --bot. Posts only to the paired owner DM on a desktop connector; if more than one is paired, pass --to owner:<connector>.',
      TEXT_FILE
    ]
  }
]
