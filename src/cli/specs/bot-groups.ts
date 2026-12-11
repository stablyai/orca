import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const BOT_GROUP_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'group', 'list'],
    summary: 'List bot groups on this machine and paired Orca servers (read-only)',
    usage: 'orca bot group list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Read-only discovery: prints each group name, id, host, reply mode, local and remote members, and thread count.',
      'With no --environment or --pairing-code (and no ORCA_ENVIRONMENT / ORCA_PAIRING_CODE override), lists groups on this machine and every saved paired Orca server, reporting any unreachable or unsupported servers explicitly.',
      'Pass --environment local to inspect only this machine without dialing paired servers, or --environment <server> / --pairing-code <code> to inspect one paired host.',
      'Only group metadata is returned; message previews, session IDs, and local storage folders are omitted.'
    ]
  }
]
