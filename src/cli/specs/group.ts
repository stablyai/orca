import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const GROUP_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['group', 'notify'],
    summary: 'Post a display-only notice to a bot group without waking any bots',
    usage:
      'orca group notify --group <group-id|name> [--thread <thread-id>] (--text <markdown> | --text-file <path|->) [--id <key>] [--label <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'group', 'thread', 'text', 'text-file', 'id', 'label'],
    notes: [
      'Shows the Markdown notice on desktop and mobile with a "Local automation" label (or --label).',
      'Starts no agent turns or model requests, even if the text contains @mentions or the group replies with all members.',
      'Notices are never included in the room history supplied to bots on later turns.',
      'The group owner must explicitly enable "Allow local script notices" for the target group in Orca; revoking it blocks further notices immediately.',
      'Pass --id <key> for idempotent retries: repeating the same key and text dedupes without creating a duplicate notice.'
    ],
    examples: [
      'orca group notify --group ops-inbox --text "Backup completed" --id backup-2026-12-20',
      'orca group notify --group <group-id> --text-file report.md --id nightly-report --json'
    ]
  }
]
