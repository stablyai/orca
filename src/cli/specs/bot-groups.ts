import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const BOT_GROUP_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'group', 'list'],
    summary: 'List bot groups on the selected Orca host (read-only)',
    usage: 'orca bot group list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Read-only discovery: prints each group name, id, host, reply mode, local and remote members, and thread count.',
      'Use --environment <server> or --pairing-code <code> to inspect a paired Orca host, or --environment local for this machine.',
      'Only group metadata is returned; message previews, session IDs, and local storage folders are omitted.'
    ]
  }
]
