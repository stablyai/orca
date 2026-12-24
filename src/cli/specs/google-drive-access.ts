import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

const flags = (...names: string[]) => [...CLI_GLOBAL_FLAGS, 'account', ...names]
const ACCOUNT =
  'Uses the connected Google account on the selected host; --account chooses one. Google enforces that account’s permissions.'

export const GOOGLE_DRIVE_ACCESS_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['drive', 'permission-role'],
    summary: 'Change an existing Drive permission’s access role',
    usage:
      'orca drive permission-role <file> <permission-id> <reader|commenter|writer> [--account <email>] [--json]',
    allowedFlags: flags('ref', 'permission', 'role'),
    positionalArgs: ['ref', 'permission', 'role'],
    notes: [
      ACCOUNT,
      'Use orca drive permissions to choose the exact permission ID. Updates that grant in place without removing it or recreating sharing. Owner and inherited permissions are refused.'
    ],
    examples: ['orca drive permission-role 1AbC…xyz 12345678901234567890 reader']
  },
  {
    path: ['drive', 'revoke'],
    summary: 'Revoke one explicit Drive sharing permission',
    usage: 'orca drive revoke <file> <permission-id> [--account <email>] [--json]',
    allowedFlags: flags('ref', 'permission'),
    positionalArgs: ['ref', 'permission'],
    notes: [
      ACCOUNT,
      'Use orca drive permissions to inspect the exact permission ID first. Owner and inherited permissions are refused. Other users may still have access through a separate group, domain or inherited permission; this revokes only the named grant. To grant access again, use orca drive share.'
    ],
    examples: ['orca drive revoke 1AbC…xyz 12345678901234567890']
  },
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
