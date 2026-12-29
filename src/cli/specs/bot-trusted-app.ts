import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'

export const BOT_TRUSTED_APP_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'trusted-app', 'trust'],
    summary:
      'Enroll a trusted local application once so it can ensure per-project bots without per-project confirmation cards',
    usage:
      'orca bot trusted-app trust --app <app-id> --name <display-name> [--namespace <prefix>]... [--preset-id <id>]... [--agent <agent>] [--confirm <fingerprint>] [--rotate-token] [--token-out-file <path>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'app',
      'name',
      'namespace',
      'preset-id',
      'agent',
      'confirm',
      'rotate-token',
      'token-out-file'
    ],
    repeatableFlags: ['namespace', 'preset-id'],
    booleanFlags: ['rotate-token'],
    notes: [
      'Must be run from the owner terminal (refused inside agent chats and bot turns).',
      'First run without --confirm prints the deterministic confirmation fingerprint; re-run with --confirm <fingerprint> to commit trust and mint the app-scoped capability token.',
      'Only the SHA-256 hash of the token is persisted by Orca. Use --token-out-file <path> to save the token directly to a 0600 file instead of printing it.'
    ]
  },
  {
    path: ['bot', 'trusted-app', 'list'],
    summary: 'List trusted local applications authorized to ensure per-project bots',
    usage: 'orca bot trusted-app list [--json]',
    allowedFlags: [...GLOBAL_FLAGS]
  },
  {
    path: ['bot', 'trusted-app', 'revoke'],
    summary: 'Revoke a trusted local application so its capability token can no longer ensure bots',
    usage: 'orca bot trusted-app revoke --app <app-id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'app']
  },
  {
    path: ['bot', 'trusted-app', 'rotate-token'],
    summary: 'Rotate the capability token of an enrolled trusted local application',
    usage: 'orca bot trusted-app rotate-token --app <app-id> [--token-out-file <path>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'app', 'token-out-file']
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
