import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

const QUEUE_NOTES = [
  'Each automation has its own ordered queue, kept on the host that owns the automation; --environment reaches a paired server.',
  "An automation's prompt takes work with `topo automations queue next --id <automation-id> --json`: it removes and prints the first item, or null when the queue is empty, and two agents never get the same item.",
  'The queue does not bypass the precheck or start runs by itself; scheduled checks still run on the trigger and skip while --max-parallel-runs flows are already running.'
]

export const AUTOMATION_QUEUE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['automations', 'queue', 'list'],
    summary: "List an automation's work queue in order",
    usage: 'topo automations queue list --id <automation-id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id'],
    notes: QUEUE_NOTES,
    examples: ['topo automations queue list --id 2f9e... --json']
  },
  {
    path: ['automations', 'queue', 'add'],
    summary: "Add an item to an automation's work queue",
    usage:
      'topo automations queue add --id <automation-id> --label <text> [--title <text>] [--note <text>] [--repo <name>] [--worktree <id>] [--source resume|todo] [--index <n>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'id',
      'label',
      'title',
      'note',
      'repo',
      'worktree',
      'source',
      'index'
    ],
    notes: QUEUE_NOTES,
    examples: [
      'topo automations queue add --id 2f9e... --label OP-46 --title "Plan paused" --worktree "repo-id::/path/to/workspace"',
      'topo automations queue add --id 2f9e... --label OP-201 --index 1'
    ]
  },
  {
    path: ['automations', 'queue', 'remove'],
    summary: "Remove an item from an automation's work queue",
    usage: 'topo automations queue remove --id <automation-id> --item <item-id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'item'],
    examples: ['topo automations queue remove --id 2f9e... --item 7c1a...']
  },
  {
    path: ['automations', 'queue', 'move'],
    summary: 'Move a queue item to another position',
    usage: 'topo automations queue move --id <automation-id> --item <item-id> --index <n> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'item', 'index'],
    examples: ['topo automations queue move --id 2f9e... --item 7c1a... --index 1']
  },
  {
    path: ['automations', 'queue', 'next'],
    summary: 'Take the first item off the queue',
    usage: 'topo automations queue next --id <automation-id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id'],
    notes: QUEUE_NOTES,
    examples: ['topo automations queue next --id 2f9e... --json']
  }
]

export const AUTOMATION_QUEUE_COMMAND_KEYS = AUTOMATION_QUEUE_COMMAND_SPECS.map((spec) =>
  spec.path.join(' ')
)
