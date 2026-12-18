import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { TEXT_FILE } from './slack'

const AS_BOT =
  "Run it from a bot's chat or one of its automation runs, on the computer that runs the bot; it acts as that bot's own Telegram bot."
const TARGET =
  'The target is `owner` (the default), an @username, name or chat id that `orca telegram find` lists, or a ref. Only the owner and who they listed under Connectors → Telegram → Who can ask can be written to.'
const REF =
  "A ref is telegram:<bot id>/<chat id>[:topic:<topic id>][:<message id>]. The bot id may be left out when only one of the bot's Telegram links can reach that chat."
const REPLY =
  'A message ref posts as a reply to it, and a topic ref (or --topic) in that topic. To answer the Telegram chat that woke you, use `orca bot reply`; your final message posts there by itself.'
const OWN =
  'Only messages the bot posted with `orca telegram post` or `attach`; any other is refused.'
const MARKDOWN = 'Text is Markdown; Telegram shows a table as one card per row.'

export const TELEGRAM_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['telegram', 'find'],
    summary: 'List whom this bot can write to in Telegram: its owner, allowed people and groups',
    usage: 'orca telegram find [<name|@username|id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'query'],
    positionalArgs: ['query'],
    notes: [
      AS_BOT,
      REF,
      "It searches names, not messages: Telegram gives bots no history. Groups the bot was messaged in but isn't allowed to post in are listed and marked."
    ]
  },
  {
    path: ['telegram', 'check'],
    summary: "Say whether this bot's Telegram link works, and whether Telegram knows a chat",
    usage: 'orca telegram check [<target>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'ref'],
    positionalArgs: ['ref'],
    notes: [AS_BOT, TARGET, "It can't tell when someone has blocked the bot; a post then says so."]
  },
  {
    path: ['telegram', 'post'],
    summary:
      'Post a message in Telegram as this bot: to its owner, or a person or group it may reach',
    usage:
      'orca telegram post [<target|ref>] (--text <text> | --text-file <path|->) [--file <path>]... [--topic <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'ref', 'text', 'text-file', 'file', 'topic'],
    repeatableFlags: ['file'],
    positionalArgs: ['ref', 'text'],
    examples: [
      "orca telegram post --text 'Build finished.'",
      "orca telegram post @maya --text 'Here is the report.' --file report.pdf"
    ],
    notes: [
      AS_BOT,
      TARGET,
      REF,
      REPLY,
      'Prints the ref of the post: `edit`, `delete`, `pin` or `react` to it, or post to it to reply. A long text goes as several messages and each --file (up to 10) as its own, each with its ref.',
      TEXT_FILE,
      MARKDOWN
    ]
  },
  {
    path: ['telegram', 'attach'],
    summary: 'Send one file in Telegram as this bot, with an optional caption',
    usage:
      'orca telegram attach [<target|ref>] --file <path> [--text <caption> | --text-file <path|->] [--topic <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'ref', 'file', 'text', 'text-file', 'topic'],
    positionalArgs: ['ref'],
    notes: [
      AS_BOT,
      TARGET,
      REF,
      REPLY,
      'Files up to 50 MB; a PNG, JPEG or WebP image up to 10 MB shows as a photo. A caption takes up to 1024 characters: send longer words with `orca telegram post --file`.'
    ]
  },
  {
    path: ['telegram', 'react'],
    summary: "Set or remove this bot's reaction on a Telegram message",
    usage: 'orca telegram react <ref> <emoji> [--remove] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'ref', 'emoji', 'remove'],
    positionalArgs: ['ref', 'emoji'],
    notes: [
      AS_BOT,
      REF,
      'Telegram takes a set of common emoji (👍 🎉 👀) and one reaction a message from a bot: a new one replaces the last, and --remove clears it whichever it is.'
    ]
  },
  {
    path: ['telegram', 'edit'],
    summary: "Replace the text of one of this bot's own Telegram posts, or a file's caption",
    usage: 'orca telegram edit <ref> (--text <text> | --text-file <path|->) [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'ref', 'text', 'text-file'],
    positionalArgs: ['ref', 'text'],
    notes: [
      AS_BOT,
      REF,
      OWN,
      'An edit fits one message: up to 4096 characters, or 1024 for a caption.',
      TEXT_FILE,
      MARKDOWN
    ]
  },
  {
    path: ['telegram', 'delete'],
    destructive: true,
    aliases: [['telegram', 'rm']],
    summary: "Delete one of this bot's own Telegram posts",
    usage: 'orca telegram delete <ref> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'ref'],
    positionalArgs: ['ref'],
    notes: [AS_BOT, REF, OWN, 'Telegram deletes a message only within 48 hours of posting it.']
  },
  {
    path: ['telegram', 'pin'],
    summary: 'Pin a Telegram message in its chat, or unpin it, as this bot',
    usage: 'orca telegram pin <ref> [--unpin] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'ref', 'unpin'],
    booleanFlags: ['unpin'],
    positionalArgs: ['ref'],
    notes: [AS_BOT, REF, 'Pins quietly. In a group the bot must be an admin allowed to pin.']
  }
]
