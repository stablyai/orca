import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const PIPELINE_COMMAND_SPECS: CommandSpec[] = [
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
