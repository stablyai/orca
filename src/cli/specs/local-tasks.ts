import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

const ID_FLAGS = [...GLOBAL_FLAGS, 'id']

export const LOCAL_TASKS_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['task', 'add'],
    summary: 'Create a local task on the Orca host',
    usage: "orca task add '<title>' [--note <text>] [--project <name>] [--as <name>] [--json]",
    allowedFlags: [...GLOBAL_FLAGS, 'title', 'note', 'project', 'as'],
    positionalArgs: ['title'],
    notes: [
      'Tasks are Markdown files in ~/.orca/tasks (or ORCA_LOCAL_TASKS_DIR) on the host running Orca, numbered T-1, T-2, ... A number is never reused.'
    ],
    examples: ["orca task add 'Review the guide' --json"]
  },
  {
    path: ['task', 'list'],
    summary: 'List local tasks',
    usage:
      'orca task list [--status todo|in_progress|done|canceled|open] [--owner <name>] [--project <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'status', 'owner', 'project'],
    examples: ['orca task list --status open --json']
  },
  {
    path: ['task', 'show'],
    summary: 'Show one local task',
    usage: 'orca task show <T-n> [--json]',
    allowedFlags: ID_FLAGS,
    positionalArgs: ['id']
  },
  {
    path: ['task', 'claim'],
    summary: 'Take a todo task as its owner',
    usage: 'orca task claim <T-n> --as <name> [--json]',
    allowedFlags: [...ID_FLAGS, 'as'],
    positionalArgs: ['id'],
    notes: [
      'Atomic: when two agents claim the same task, one wins and the other exits non-zero with the owner in the message.'
    ],
    examples: ['orca task claim T-2 --as agent-a --json']
  },
  {
    path: ['task', 'release'],
    summary: 'Give a claimed task back (todo, no owner)',
    usage: 'orca task release <T-n> (--as <owner> | --force) [--json]',
    allowedFlags: [...ID_FLAGS, 'as', 'force'],
    positionalArgs: ['id'],
    notes: ['Only the owner releases; --force recovers a task left by an agent that stopped.'],
    examples: ['orca task release T-2 --as agent-a', 'orca task release T-2 --force']
  },
  {
    path: ['task', 'done'],
    summary: 'Mark a local task done',
    usage: 'orca task done <T-n> [--json]',
    allowedFlags: ID_FLAGS,
    positionalArgs: ['id']
  },
  {
    path: ['task', 'cancel'],
    summary: 'Cancel a local task',
    usage: 'orca task cancel <T-n> [--reason <text>] [--json]',
    allowedFlags: [...ID_FLAGS, 'reason'],
    positionalArgs: ['id'],
    examples: ["orca task cancel T-3 --reason 'Duplicate of T-2'"]
  },
  {
    path: ['task', 'link'],
    summary: 'Print a Markdown link to a task, to paste in a chat or an item',
    usage: 'orca task link <T-n> [--json]',
    allowedFlags: ID_FLAGS,
    positionalArgs: ['id']
  }
]
