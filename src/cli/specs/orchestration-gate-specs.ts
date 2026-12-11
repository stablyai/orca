import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const ORCHESTRATION_GATE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['orchestration', 'gate-create'],
    summary: 'Create a decision gate blocking a task',
    usage:
      'orca orchestration gate-create --task <task_id> --question <text> [--options <json_array>] [--from <handle>] [--retry-request <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'task', 'question', 'options', 'from', 'retry-request'],
    identityFlagRoles: { from: 'caller' }
  },
  {
    path: ['orchestration', 'gate-resolve'],
    summary: 'Resolve a pending decision gate',
    usage:
      'orca orchestration gate-resolve --id <gate_id> --resolution <text> [--from <handle>] [--retry-request <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'resolution', 'from', 'retry-request'],
    identityFlagRoles: { from: 'caller' },
    notes: [
      'Only the caller bound as that Run\'s coordinator may resolve a gate: the terminal or session that created the Run with `orchestration run-create`, or the one that resumed it with `orchestration run-use --id <run_id>`.',
      'An unbound caller, including a worker of that Run, is refused with `run_required` and the gate stays pending. A worker of that Run cannot resolve its gates.',
      'A desktop window, or a paired device that is not an agent CLI, uses the same rule and is recorded as the board. A CLI coordinator is recorded as a terminal, or as a dispatch when that caller also has an active worker Dispatch.'
    ]
  },
  {
    path: ['orchestration', 'gate-list'],
    summary: 'List decision gates',
    usage:
      'orca orchestration gate-list [--task <task_id>] [--status <status>] [--run <run_id>] [--from <handle>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'task', 'status', 'run', 'from'],
    identityFlagRoles: { from: 'caller' },
    notes: [
      '--run inspects a named Run without binding; otherwise gates are scoped to the caller.',
      'Resolved gates include who resolved them. Brief JSON uses resolvedBy and resolvedAt; --full --json uses resolved_by ({ kind, handle, dispatch_id, run_id }) and resolved_at. Older gates with no resolver still list.'
    ]
  }
]
