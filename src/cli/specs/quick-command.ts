import type { CommandSpec } from '../discovery/command-spec'
import { LOCAL_COMMAND_FLAGS } from '../arguments/args'

export const QUICK_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['quick-command', 'list'],
    summary: 'List saved terminal Quick Commands',
    usage: 'orca quick-command list [--scope global|repo] [--repo <selector>] [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'scope', 'repo'],
    examples: [
      'orca quick-command list',
      'orca quick-command list --scope global --json',
      'orca quick-command list --repo my-repo'
    ]
  },
  {
    path: ['quick-command', 'show'],
    summary: 'Show details for a saved Quick Command',
    usage: 'orca quick-command show <id> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'id'],
    positionalArgs: ['id'],
    examples: ['orca quick-command show qc-12345678', 'orca quick-command show qc-12345678 --json']
  },
  {
    path: ['quick-command', 'add'],
    summary: 'Create a new saved Quick Command',
    usage:
      'orca quick-command add --label <name> (--command <cmd> | --command-file <path|->) [--action terminal-command|agent-prompt] [--agent <agent>] [--scope global|repo] [--repo <selector>] [--append-enter | --no-append-enter] [--json]',
    booleanFlags: ['append-enter', 'no-append-enter'],
    allowedFlags: [
      ...LOCAL_COMMAND_FLAGS,
      'label',
      'command',
      'command-file',
      'action',
      'agent',
      'scope',
      'repo',
      'append-enter',
      'no-append-enter'
    ],
    examples: [
      'orca quick-command add --label "Dev Server" --command "pnpm dev"',
      'orca quick-command add --label "Build" --command "pnpm build" --scope repo --repo my-repo --json'
    ]
  },
  {
    path: ['quick-command', 'edit'],
    summary: 'Update an existing saved Quick Command in place',
    usage:
      'orca quick-command edit <id> [--label <name>] [--command <cmd> | --command-file <path|->) [--scope global|repo] [--repo <selector>] [--append-enter | --no-append-enter] [--json]',
    booleanFlags: ['append-enter', 'no-append-enter'],
    allowedFlags: [
      ...LOCAL_COMMAND_FLAGS,
      'id',
      'label',
      'command',
      'command-file',
      'scope',
      'repo',
      'append-enter',
      'no-append-enter'
    ],
    positionalArgs: ['id'],
    examples: [
      'orca quick-command edit qc-12345678 --label "Start Dev" --command "pnpm run dev"',
      'orca quick-command edit qc-12345678 --no-append-enter --json'
    ]
  },
  {
    path: ['quick-command', 'rm'],
    aliases: [['quick-command', 'delete']],
    destructive: true,
    summary: 'Remove a saved Quick Command',
    usage: 'orca quick-command rm <id> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'id'],
    positionalArgs: ['id'],
    examples: ['orca quick-command rm qc-12345678']
  }
]
