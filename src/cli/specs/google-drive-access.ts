import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

const flags = (...names: string[]) => [...CLI_GLOBAL_FLAGS, 'account', ...names]
const ACCOUNT =
  'Uses the connected Google account on the selected host; --account chooses one. Google enforces that account’s permissions.'

export const GOOGLE_DRIVE_ACCESS_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['drive', 'permissions'],
    summary: 'Inspect who can access a Drive file',
    usage:
      'orca drive permissions <file> [--limit <n>] [--page <token>] [--account <email>] [--json]',
    allowedFlags: flags('ref', 'limit', 'page'),
    positionalArgs: ['ref'],
    notes: [
      ACCOUNT,
      'Lists permission IDs, roles, users/groups/domains, link discovery and inheritance as Google reports them. Pages are limited to 20 by default, up to 50; use the next-page command to continue.'
    ],
    examples: ['orca drive permissions 1AbC…xyz']
  }
]
