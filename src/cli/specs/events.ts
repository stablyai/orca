import { CLI_GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const EVENT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['events', 'subscribe'],
    summary: 'Stream live terminal agent status as newline-delimited JSON',
    usage:
      'orca events subscribe [--type agent.status.changed] [--worktree <selector>] [--terminal <handle>] [--environment <id>] --json',
    allowedFlags: [...CLI_GLOBAL_FLAGS, 'type', 'worktree', 'terminal'],
    notes: [
      'Starts with subscription_started, then prints one JSON object per status change.',
      'After events_lost, the command exits nonzero. Subscribe again and run orca worktree ps --json on the same host to reconcile.'
    ],
    examples: [
      'orca events subscribe --json',
      "orca events subscribe --worktree 'id:<workspace-id>' --environment buildbox --json"
    ]
  }
]
