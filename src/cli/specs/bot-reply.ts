import {
  CONNECTOR_REPLY_CHOICE_MAX_CHARS,
  CONNECTOR_REPLY_MAX_CHOICES,
  CONNECTOR_REPLY_MAX_FILES
} from '#shared/connectors/connector-action-metadata'
import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'
import { SLACK_MARKDOWN, SLACK_MENTION, TEXT_FILE } from './slack'

export const BOT_REPLY_COMMAND_SPEC: CommandSpec = {
  path: ['bot', 'reply'],
  summary: 'Answer, as this bot, in the issue, pull request or thread that woke this run',
  rootHelp: { section: 'Bots', summary: 'Answer, as the bot, where this run was woken' },
  usage:
    'orca bot reply [--plain] [--text <text> | --text-file <path|->] [--note <path:line:text>]... [--file <path>]... [--choice <label>]... [--react <emoji>] [--json]\n       orca bot reply --card-file <path|-> [--json]\n       orca bot reply --leave-thread [--json]',
  allowedFlags: [
    ...GLOBAL_FLAGS,
    'text',
    'text-file',
    'note',
    'file',
    'choice',
    'card-file',
    'react',
    'plain',
    'leave-thread'
  ],
  booleanFlags: ['leave-thread', 'plain'],
  repeatableFlags: ['note', 'file', 'choice'],
  notes: [
    'In Feishu / Lark, --plain with --text or --text-file alone sends a copyable text bubble. Markdown stays literal. Keep it within 24 KiB including the JSON wrapper.',
    'For a progress note, a question or line notes before your final message, which Orca posts there for you. Anywhere else, use `gh`, `orca linear` or `orca slack`.',
    'On a pull request, each --note posts as an inline review note (up to 30) with --text as the review, and your final message is then not posted; elsewhere notes follow the text as path:line lines.',
    `--file attaches a file (up to ${CONNECTOR_REPLY_MAX_FILES} files, within the service's limit) in the Slack, Feishu / Lark, Telegram or iMessage chat that woke you. Repeat it to send several, with optional --text in the same call. Services that take no files refuse --file without posting.`,
    `--choice puts a button under your --text in the Slack thread that woke you (up to ${CONNECTOR_REPLY_MAX_CHOICES}, each up to ${CONNECTOR_REPLY_CHOICE_MAX_CHARS} characters). Repeat it for each option. When someone who can ask you presses one, it comes back to you as their next message in the thread, with the label as its text; the first press is the answer and the buttons close. GitHub and Linear take no buttons.`,
    '--card-file <path|-> posts a JSON card (fields, table, charts, image, links) alone in the Slack thread that woke you; - reads stdin. GitHub and Linear take no cards: reply with --text.',
    'In a Slack thread, Orca manages the reactions on the message that woke you, so never add 👀 or ✅ yourself. Use `--react` only when a reaction such as 👍 is your whole response, and then make your final message only NO_REPLY.',
    '--leave-thread stops Orca waking you in the thread that woke you, until someone @mentions you there (or replies directly to you on Telegram). Only you and only that thread; Orca posts the confirmation. Use it alone, when the person asking wants you to leave.',
    TEXT_FILE,
    `In Slack: ${SLACK_MENTION} ${SLACK_MARKDOWN}`
  ]
}
