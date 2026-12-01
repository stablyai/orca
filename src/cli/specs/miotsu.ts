import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

const SELECTION_FLAGS = [...GLOBAL_FLAGS, 'installation', 'origin', 'account']

export const MIOTSU_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['miotsu', 'connect'],
    summary:
      'Connect a Miotsu instance with a scoped integration token read from the environment or stdin',
    usage:
      'kairo miotsu connect <url> [--account <label>] [--expires-at <iso>] [--allow-loopback-http] [--confirm-api-origin] [--confirm-authentication] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'url',
      'account',
      'expires-at',
      'allow-loopback-http',
      'confirm-api-origin',
      'confirm-authentication'
    ],
    booleanFlags: ['allow-loopback-http', 'confirm-api-origin', 'confirm-authentication'],
    positionalArgs: ['url'],
    notes: [
      'Reads the token from KAIRO_MIOTSU_TOKEN, or from stdin when that variable is unset, so it never lands in shell history or a process list.',
      'The token is stored in the OS keychain per (installation id, API origin, account) and is never returned to the renderer, logs or CLI output.',
      '--confirm-api-origin and --confirm-authentication accept a discovery change only after you have reviewed it.'
    ],
    examples: [
      'KAIRO_MIOTSU_TOKEN=... kairo miotsu connect https://miotsu.example.com',
      'printf %s "$MIOTSU_TOKEN" | kairo miotsu connect https://miotsu.example.com --account work',
      'kairo miotsu connect https://miotsu.example.com --allow-loopback-http --json'
    ]
  },
  {
    path: ['miotsu', 'status'],
    summary: 'Show saved Miotsu connections without their tokens',
    usage: 'kairo miotsu status [--account <label>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'account'],
    examples: ['kairo miotsu status', 'kairo miotsu status --account work --json']
  },
  {
    path: ['miotsu', 'disconnect'],
    summary: 'Revoke a Miotsu token and delete the local credential',
    usage:
      'kairo miotsu disconnect [--installation <id>] [--origin <url>] [--account <label>] [--json]',
    allowedFlags: SELECTION_FLAGS,
    destructive: true,
    notes: [
      'Calls DELETE /tokens/current on the Miotsu instance, then deletes the local credential.',
      'If revocation fails, the local connection is kept and the command reports the partial failure.'
    ],
    examples: ['kairo miotsu disconnect', 'kairo miotsu disconnect --account work --json']
  },
  {
    path: ['miotsu', 'verify'],
    summary: 'Re-check a saved Miotsu token with a read-only API request',
    usage:
      'kairo miotsu verify [--installation <id>] [--origin <url>] [--account <label>] [--json]',
    allowedFlags: SELECTION_FLAGS,
    notes: [
      'Performs one authenticated read and never a write.',
      'A revoked or expired token clears the local token but keeps the connection record.'
    ],
    examples: ['kairo miotsu verify', 'kairo miotsu verify --account work --json']
  }
]
