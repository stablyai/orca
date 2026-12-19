import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_MIGRATION_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'export'],
    summary:
      "Package a bot's soul, memory, custom skills, MCP tools config, automations, open items, Look Around, avatar, and Home Chat handoff into a secret-free migration bundle",
    usage: 'orca bot export <bot> --out <file> [--max-file-size <size>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'out', 'max-file-size'],
    positionalArgs: ['bot'],
    notes: [
      'Excludes Orca-written files (CLAUDE.md, AGENTS.md, bot.json), host-bound IDs, large binaries/logs, and plaintext secrets.',
      'Rewrites local absolute paths and redacts secrets/pairing codes in the cleaned Home Chat transcript and Migration Handoff summary.',
      'Use --max-file-size (for example 512kb or 2mb) to override the per-file size limit; skipped paths are listed as warnings.',
      'Use a .gz filename (for example bot.orca-bot.json.gz) to write a gzip-compressed bundle.'
    ]
  },
  {
    path: ['bot', 'import'],
    summary:
      'Recreate a bot on this Orca from an exported migration bundle file or directly from a paired Orca server',
    usage:
      'orca bot import <file> [--name <name>] [--agent <agent>] [--enable-automations] [--no-handoff] [--dry-run] [--json]\n       orca bot import --from-orca <server> --bot <bot> [--max-file-size <size>] [--name <name>] [--agent <agent>] [--enable-automations] [--no-handoff] [--dry-run] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'file',
      'from-orca',
      'bot',
      'max-file-size',
      'name',
      'agent',
      'enable-automations',
      'no-handoff',
      'dry-run'
    ],
    positionalArgs: ['file'],
    booleanFlags: ['enable-automations', 'no-handoff', 'dry-run'],
    notes: [
      'Assigns fresh host IDs and regenerates CLAUDE.md, AGENTS.md, and bot.json on the target Orca.',
      'Writes the archived Home Chat transcript to memory/archive/migrated-home-chat.md, the summary to memory/migration-handoff.md, appends a dated pointer to MEMORY.md, and posts the handoff to Home Chat unless --no-handoff is passed.',
      'Portable automations and Look Around are imported paused by default so nothing runs twice; pass --enable-automations to preserve automation enabled state.',
      'Re-importing the same bundle is idempotent: it does not duplicate the MEMORY.md pointer line or post the handoff twice.'
    ]
  }
]
