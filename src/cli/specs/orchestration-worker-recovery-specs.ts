import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const ORCHESTRATION_WORKER_RECOVERY_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['orchestration', 'checkpoint-record'],
    summary: 'Record a durable task/worktree checkpoint for worker handoff and quota recovery',
    usage:
      'orca orchestration checkpoint-record --task <task_id> [--worktree <id>] [--dispatch <id>] [--branch <ref>] [--head <sha>] [--dirty] [--completed <step>]... [--pending <change>]... [--check <cmd:status[:summary]>]... [--effect <kind:status[:target[:ref]]>]... [--summary <text>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'task',
      'worktree',
      'dispatch',
      'branch',
      'head',
      'dirty',
      'completed',
      'pending',
      'check',
      'effect',
      'summary'
    ],
    repeatableFlags: ['completed', 'pending', 'check', 'effect'],
    booleanFlags: ['dirty'],
    notes: [
      'Checkpoints are stored in orchestration.db by task and worktree so a replacement coordinator can read and continue after a manual coordinator switch.',
      'Check format: <command>:<passed|failed|not_run|unknown>[:<summary>].',
      'Effect format: <git_push|pull_request|merge|deploy|external_write|other>:<confirmed|not_started|uncertain>[:<target>[:<reference>]].'
    ]
  },
  {
    path: ['orchestration', 'checkpoint-read'],
    summary: 'Read the latest durable checkpoint and quota-recovery record for a task or worktree',
    usage: 'orca orchestration checkpoint-read (--task <task_id> | --worktree <id>) [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'task', 'worktree']
  },
  {
    path: ['orchestration', 'quota-pools'],
    summary: 'Show persisted worker quota-pool states for a bot scope and optional task recovery',
    usage: 'orca orchestration quota-pools --scope <bot_id> [--task <task_id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'scope', 'task']
  },
  {
    path: ['orchestration', 'quota-pool-reset'],
    summary: 'Manually reactivate an exhausted worker quota pool before its reset time',
    usage: 'orca orchestration quota-pool-reset --scope <bot_id> --pool <pool_id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'scope', 'pool']
  }
]
