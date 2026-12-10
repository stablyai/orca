import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

const OWNER_ONLY = "Owner only: refused from a bot's chat."

export const TELEGRAM_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['telegram', 'status'],
    summary: 'Show connected local Telegram bots, polling status, and allowlist counts',
    usage: 'orca telegram status [--bot <name|id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot'],
    notes: [
      'Telegram connects directly from this host over HTTPS long polling with zero Orca Cloud dependency.',
      'Requires ORCA_TELEGRAM_CONNECTOR=1 on the host.'
    ],
    examples: ['orca telegram status', 'orca telegram status --bot Scout']
  },
  {
    path: ['telegram', 'connect'],
    summary: 'Connect a BotFather token directly to an Orca bot on this host',
    usage:
      'orca telegram connect --bot <name|id> (--token-stdin | --token-file <path>) --owner <userId> [--owner-name <name>] [--allow <id>[,...]] [--clear-webhook] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'bot',
      'token-stdin',
      'token-file',
      'owner',
      'owner-name',
      'allow',
      'clear-webhook'
    ],
    booleanFlags: ['token-stdin', 'clear-webhook'],
    notes: [
      'Reads the BotFather token from stdin (--token-stdin) or a file (--token-file) so secrets stay out of shell history.',
      '--owner sets the numeric Telegram user ID of the bot owner; --allow adds extra numeric Telegram user IDs (comma-separated).',
      'Pass --clear-webhook to remove an existing webhook on that Telegram bot before starting long polling.',
      OWNER_ONLY
    ],
    examples: [
      'printf %s "$TG_TOKEN" | orca telegram connect --bot Scout --token-stdin --owner 123456789',
      'orca telegram connect --bot Scout --token-file ~/.secrets/tg.token --owner 123456789 --allow 987654321'
    ]
  },
  {
    path: ['telegram', 'disconnect'],
    summary: 'Disconnect a Telegram bot from an Orca bot and remove its stored token',
    usage: 'orca telegram disconnect --bot <name|id> [--telegram-bot <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'telegram-bot'],
    notes: [OWNER_ONLY],
    examples: ['orca telegram disconnect --bot Scout']
  },
  {
    path: ['telegram', 'allowlist', 'list'],
    summary: 'List the Telegram owner and allowlisted user IDs for a bot',
    usage: 'orca telegram allowlist list --bot <name|id> [--telegram-bot <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'telegram-bot'],
    examples: ['orca telegram allowlist list --bot Scout']
  },
  {
    path: ['telegram', 'allowlist', 'add'],
    summary: 'Add a numeric Telegram user ID to a bot allowlist',
    usage:
      'orca telegram allowlist add --bot <name|id> --user <userId> [--name <label>] [--telegram-bot <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'user', 'name', 'telegram-bot'],
    notes: [OWNER_ONLY],
    examples: ['orca telegram allowlist add --bot Scout --user 987654321 --name "Alex"']
  },
  {
    path: ['telegram', 'allowlist', 'remove'],
    summary: 'Remove a numeric Telegram user ID from a bot allowlist',
    usage:
      'orca telegram allowlist remove --bot <name|id> --user <userId> [--telegram-bot <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'user', 'telegram-bot'],
    notes: [OWNER_ONLY],
    examples: ['orca telegram allowlist remove --bot Scout --user 987654321']
  },
  {
    path: ['telegram', 'send'],
    summary: 'Send a direct message to an allowlisted Telegram user as a connected bot',
    usage:
      'orca telegram send --to <userId> (--text <message> | --text-file <path>) [--bot <name|id>] [--telegram-bot <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'to', 'text', 'text-file', 'bot', 'telegram-bot'],
    notes: [
      'Enforces strict allowlist checks: only the bot owner or an allowlisted Telegram user ID can receive messages.',
      "From a bot's chat, --bot defaults to that bot."
    ],
    examples: ["orca telegram send --to 123456789 --text 'Build succeeded.'"]
  }
]
