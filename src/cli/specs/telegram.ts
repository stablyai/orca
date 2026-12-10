import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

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
    path: ['telegram', 'allowlist', 'list'],
    summary: 'List the Telegram owner and allowlisted user IDs for a bot',
    usage: 'orca telegram allowlist list --bot <name|id> [--telegram-bot <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'telegram-bot'],
    examples: ['orca telegram allowlist list --bot Scout']
  },

  {
    path: ['telegram', 'send'],
    summary: 'Send a direct message to an allowlisted Telegram user as a connected bot',
    usage:
      'orca telegram send --to <userId> (--text <message> | --text-file <path>) [--bot <name|id>] [--telegram-bot <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'to', 'text', 'text-file', 'bot', 'telegram-bot'],
    notes: [
      'Enforces strict allowlist checks: only the bot owner or an allowlisted Telegram user ID can receive messages.',
      "Run from the bot's chat on its host. --bot, if provided, must name that bot."
    ],
    examples: ["orca telegram send --to 123456789 --text 'Build succeeded.'"]
  }
]
