import { ORCHESTRATION_STATUS_RULE } from '../../shared/orchestration/mailbox/agent-status-rule'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { CANCELLED_TASK_RESULT } from '../../shared/orchestration/orchestration-task-cancellation'
import type { CommandSpec } from '../discovery/command-spec'

export const ORCHESTRATION_TASK_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['orchestration', 'task-create'],
    summary: 'Create an orchestration task',
    rootHelp: { section: 'Orchestration', order: -1 },
    usage:
      'orca orchestration task-create (--spec <text> | --spec-file <path|->) [--task-title <text>] [--display-name <text>] [--model <model>] [--effort <effort>] [--speed <standard|fast>] [--deps <json_array>] [--parent <task_id>] [--run <run_id>] [--from <handle>] [--retry-request <id>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'spec',
      'spec-file',
      'task-title',
      'display-name',
      'model',
      'effort',
      'speed',
      'deps',
      'parent',
      'run',
      'from',
      'retry-request'
    ],
    identityFlagRoles: { from: 'caller' },
    notes: [
      '--speed standard|fast selects Codex or Claude speed independently of model and effort. Fresh workers inherit task speed unless overridden. Omit for agent defaults. Cannot override speed with --terminal.',
      '--model and --effort save defaults for fresh worker-start --task launches, including retries. --effort requires --model; agent/model compatibility is checked when the worker starts. An explicit worker-start --model replaces both defaults; --effort alone overrides the task effort. Reusing --terminal keeps its running configuration.'
    ]
  },
  {
    path: ['orchestration', 'task-list'],
    summary: 'List orchestration tasks',
    rootHelp: { section: 'Orchestration', order: -1 },
    usage:
      'orca orchestration task-list [--status <status>] [--ready] [--brief] [--run <run_id>] [--from <handle>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'status', 'ready', 'brief', 'run', 'from'],
    booleanFlags: ['brief'],
    identityFlagRoles: { from: 'caller' },
    notes: [
      'Rows show id, status, and title; --full adds each spec and result, where --brief collapses whitespace and caps each spec at 160 characters.'
    ]
  },
  {
    path: ['orchestration', 'task-update'],
    summary: 'Update a task status or passive worker note',
    rootHelp: { section: 'Orchestration', order: -1 },
    usage:
      'orca orchestration task-update [--id <task_id>] (--status <status> [--result <text>] | --note <text> | --note-file <path|->) [--run <run_id>] [--from <handle>] [--dispatch-capability <token>] [--retry-request <id>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'id',
      'status',
      'result',
      'note',
      'note-file',
      'run',
      'from',
      'dispatch-capability',
      'retry-request'
    ],
    identityFlagRoles: { from: 'caller' },
    notes: [
      ORCHESTRATION_STATUS_RULE,
      '--note (<= 500 chars, active workers only, omit --id) records passive progress on your active Dispatch without changing status; coordinators update --status with --id.',
      'Valid --status values: pending, ready, dispatched, completed, failed, blocked.',
      `To cancel a Task, stop or abandon its worker, then set --status failed --result ${CANCELLED_TASK_RESULT}; a later worker-start --retry-of reopens it.`
    ]
  }
]
