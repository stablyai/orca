import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_MIGRATION_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'export'],
    summary:
      "Package a bot's soul, memory, custom skills, MCP tools config, automations, and open items into a secret-free migration bundle",
    usage: 'orca bot export <bot> --out <file> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'out'],
    positionalArgs: ['bot'],
    notes: [
      'Excludes Orca-written files (CLAUDE.md, AGENTS.md, bot.json), host-bound IDs, and plaintext secrets.',
      'Use a .gz filename (for example bot.orca-bot.json.gz) to write a gzip-compressed bundle.'
    ]
  },
  {
    path: ['bot', 'import'],
    summary:
      'Recreate a bot on this Orca from an exported migration bundle file or directly from a paired Orca server',
    usage:
      'orca bot import <file> [--name <name>] [--agent <agent>] [--enable-automations] [--dry-run] [--json]\n       orca bot import --from-orca <server> --bot <bot> [--name <name>] [--agent <agent>] [--enable-automations] [--dry-run] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'file',
      'from-orca',
      'bot',
      'name',
      'agent',
      'enable-automations',
      'dry-run'
    ],
    positionalArgs: ['file'],
    booleanFlags: ['enable-automations', 'dry-run'],
    notes: [
      'Assigns fresh host IDs and regenerates CLAUDE.md, AGENTS.md, and bot.json on the target Orca.',
      'Portable automations are created paused by default so nothing runs twice; pass --enable-automations to preserve their enabled state.',
      'Prints an import report listing what migrated, what could not be carried over, and which secrets/connectors must be re-entered on the target.'
    ]
  }
]
