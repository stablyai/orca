import type { CommandSpec } from '../discovery/command-spec'
import { LOCAL_COMMAND_FLAGS } from '../arguments/args'

const NOTES = [
  'Local only: task groups are launched and archived on this computer; --environment and --pairing-code are refused.',
  'The host records the launch. Re-running create with the same request returns the same group; changing an approved field under the same task id is refused.'
]

/** Narrow formal task-group CLI for Jack13 per ADR-0001. Owner room administration stays in Orca. */
export const TASK_GROUP_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['group', 'create'],
    summary: 'Idempotently create a bot group from an Owner-approved task launch request',
    usage: 'orca group create --request <launch-request.json> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'request'],
    examples: ['orca group create --request .orca/tasks/dev-20261218-001/launch.json --json'],
    notes: [
      ...NOTES,
      'The request names taskId, template name/version, groupName, members, defaultResponder, taskCard and approval files.',
      'Members/defaultResponder accept bot ids or names. The approval file must carry the current task card SHA-256 and taskId; changed card bytes or mismatched approval are refused.'
    ]
  },
  {
    path: ['group', 'list'],
    summary: 'List task-owned bot groups on this Orca host',
    usage: 'orca group list [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    notes: [
      NOTES[0],
      'Only groups launched through the task-group API are listed; owner-created groups stay in the Orca UI.'
    ]
  },
  {
    path: ['group', 'show'],
    summary: 'Read one page of a task group and its members',
    usage:
      'orca group show --group <group-id> [--thread <thread-id>] [--before <sequence>] [--include-replies] [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'group', 'thread', 'before', 'include-replies'],
    booleanFlags: ['include-replies'],
    notes: [
      NOTES[0],
      'Without --json the output is a readable, lossy summary; use --json for the full record and posts.'
    ]
  },
  {
    path: ['group', 'send'],
    summary: 'Post a text message to a task group',
    usage:
      'orca group send --group <group-id> --revision <n> (--text <text> | --text-file <file>) [--message-id <uuid>] [--follow-ups steer|queue] [--json]',
    allowedFlags: [
      ...LOCAL_COMMAND_FLAGS,
      'group',
      'revision',
      'text',
      'text-file',
      'message-id',
      'follow-ups'
    ],
    notes: [
      NOTES[0],
      '--revision must be the current group revision returned by create/list/show. Pass a stable UUID with --message-id when retrying an ambiguous send; the host deduplicates on it.',
      'A text message only; images are outside the task-group v1 surface.'
    ]
  },
  {
    path: ['group', 'archive'],
    summary: 'Export a complete task-group snapshot and content-addressed archive manifest',
    usage: 'orca group archive --group <group-id> --out <archive-directory> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'group', 'out'],
    notes: [
      NOTES[0],
      'Writes snapshot.json and manifest.json into an existing or new directory and refuses to overwrite either file. The Owner confirms closure before any delete.'
    ]
  },
  {
    path: ['group', 'delete'],
    destructive: true,
    summary: 'Delete a task group only after verifying a current complete archive',
    usage: 'orca group delete --group <group-id> --archive-manifest <manifest.json> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'group', 'archive-manifest'],
    notes: [
      NOTES[0],
      'The host verifies the manifest schema, groupId/taskId, snapshot size and SHA-256, and that a fresh export of the group still equals the archived snapshot. Any post after archiving makes the archive stale and blocks deletion. Deletion is a hard delete of the Orca room; bots stay. The task id keeps a tombstone and cannot be relaunched.'
    ]
  }
]
