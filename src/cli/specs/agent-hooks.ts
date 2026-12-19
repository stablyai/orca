import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { LOCAL_COMMAND_FLAGS } from '../arguments/args'

export const AGENT_HOOK_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['agent', 'hooks', 'prepare-codex'],
    summary: "Prepare a WSL pane's Quibo-managed Codex home before a shell launch",
    usage: 'orca agent hooks prepare-codex',
    allowedFlags: [...LOCAL_COMMAND_FLAGS]
  },
  {
    path: ['agent', 'hooks', 'status'],
    summary: 'Show whether Quibo-managed agent status hooks are enabled locally and on SSH hosts',
    usage: 'orca agent hooks status [--environment <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    examples: [
      'orca agent hooks status',
      'orca agent hooks status --environment my-ssh-host',
      'orca agent hooks status --json'
    ]
  },
  {
    path: ['agent', 'hooks', 'off'],
    summary: 'Disable Quibo-managed agent status hooks and remove local hook entries',
    usage: 'orca agent hooks off [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    examples: ['orca agent hooks off']
  },
  {
    path: ['agent', 'hooks', 'on'],
    summary: 'Enable Quibo-managed agent status hooks',
    usage: 'orca agent hooks on [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    examples: ['orca agent hooks on']
  }
]
