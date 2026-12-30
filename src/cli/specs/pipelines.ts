import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'

export const PIPELINE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['pipeline', 'run'],
    summary: 'Run a trusted agent and command pipeline',
    usage:
      'orca pipeline run <id> [--repo <selector>] [--worktree <selector>] [--input k=v] [--start-at <stage>] [--dry-run] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'id',
      'repo',
      'worktree',
      'input',
      'start-at',
      'dry-run',
      'retry-request'
    ],
    positionalArgs: ['id'],
    repeatableFlags: ['input'],
    notes: [
      'Repository pipelines require approval of the current content hash in Orca. The CLI cannot grant trust. Gates, actions, retries and automatic triggers are not supported yet.'
    ],
    examples: ['orca pipeline run dev-review --input task=fix-login --json']
  },
  {
    path: ['pipeline', 'runs'],
    summary: 'List pipeline Runs',
    usage: 'orca pipeline runs [--repo <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'repo'],
    examples: ['orca pipeline runs --json']
  },
  {
    path: ['pipeline', 'status'],
    summary: 'Show a pipeline Run and its stages',
    usage: 'orca pipeline status <run> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'run'],
    positionalArgs: ['run'],
    examples: ['orca pipeline status run_123 --json']
  },
  {
    path: ['pipeline', 'cancel'],
    summary: 'Stop pipeline workers and cancel remaining stages',
    usage: 'orca pipeline cancel <run> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'run', 'retry-request'],
    positionalArgs: ['run'],
    notes: ['Worktrees are retained. An unconfirmed worker stop keeps the Run cancelling.'],
    examples: ['orca pipeline cancel run_123 --json']
  },
  {
    path: ['pipeline', 'gate'],
    summary: 'Ask Orca again to decide a waiting pipeline gate',
    usage: 'orca pipeline gate <run> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'run'],
    positionalArgs: ['run'],
    notes: [
      'Only a person in the Orca app can approve or reject a gate; this command shows the prompt again.'
    ],
    examples: ['orca pipeline gate run_123']
  },
  {
    path: ['pipeline', 'list'],
    summary: 'List saved pipeline definitions without executing them',
    usage: 'orca pipeline list [--repo <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'repo'],
    notes: [
      'Reads the primary checkout of the enclosing repository and personal pipelines on this host. Use --environment for a served remote host.'
    ],
    examples: ['orca pipeline list', 'orca pipeline list --repo my-repo --json']
  },
  {
    path: ['pipeline', 'show'],
    summary: 'Show a saved pipeline definition',
    usage: 'orca pipeline show <id> [--repo <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'repo', 'id'],
    positionalArgs: ['id'],
    examples: ['orca pipeline show dev-review --json']
  },
  {
    path: ['pipeline', 'validate'],
    summary: 'Validate a YAML file or the saved pipeline catalog',
    usage: 'orca pipeline validate [<file>] [--repo <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'repo', 'file'],
    positionalArgs: ['file'],
    notes: [
      'A file is read on the CLI machine and validated locally. Without a file, validates the saved catalog on the selected host. Nothing executes.'
    ],
    examples: [
      'orca pipeline validate .orca/pipelines/dev-review.yaml',
      'orca pipeline validate --json'
    ]
  }
]
