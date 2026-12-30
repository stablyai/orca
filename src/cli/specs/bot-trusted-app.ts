import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'

export const BOT_TRUSTED_APP_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'trusted-app', 'list'],
    summary: 'List trusted local applications authorized to ensure per-project bots',
    usage: 'orca bot trusted-app list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Enrollment, token rotation, and revocation are desktop-owner-only operations (`bots.trustedApps.register|rotateToken|revoke`).'
    ]
  },
  {
    path: ['bot', 'ensure'],
    summary:
      'Idempotently create or look up a per-project bot for an enrolled trusted application, with verified preset loading and session/worker mapping receipt',
    usage:
      'orca bot ensure --app <app-id> --external-key <key> [--app-token-file <path>] [--preset <dir>] [--preset-digest <sha256>] [--name <name>] [--agent <agent>] [--project-id <id>] [--project-name <name>] [--no-home-chat] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'app',
      'external-key',
      'app-token-file',
      'preset',
      'preset-digest',
      'name',
      'agent',
      'project-id',
      'project-name',
      'no-home-chat'
    ],
    booleanFlags: ['no-home-chat'],
    notes: [
      'Requires an enrolled trusted application capability token via ORCA_TRUSTED_APP_TOKEN or --app-token-file <path>. Ordinary callers must continue using `orca bot create --offer`.',
      'Lookup is strictly by (--app, --external-key), never by bot title or folder name. Repeated calls return the existing bot without overwriting SOUL.md, SYSTEM.md, MEMORY.md, avatar, workers, or chats.',
      'When --preset <dir> is passed, Orca validates manifest.json, SOUL.md, optional SYSTEM.md, avatar PNG, and worker templates before creating anything, and returns a structured load receipt with SHA-256 checksums and Home Chat / worker mappings.'
    ]
  },
  {
    path: ['bot', 'binding', 'show'],
    summary:
      'Inspect a bound project bot, its preset load receipt, and live Home Chat / worker mappings shared with Orca desktop',
    usage:
      'orca bot binding show (--app <app-id> --external-key <key> | --bot <id|name>) [--ensure-home-chat] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'app', 'external-key', 'bot', 'ensure-home-chat'],
    booleanFlags: ['ensure-home-chat']
  },
  {
    path: ['bot', 'binding', 'list'],
    summary: 'List all externally bound project bots, optionally filtered by trusted app id',
    usage: 'orca bot binding list [--app <app-id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'app']
  }
]
