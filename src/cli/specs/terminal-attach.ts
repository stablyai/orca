import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const TERMINAL_ATTACH_COMMAND_SPEC: CommandSpec = {
  path: ['terminal', 'attach'],
  summary: "Watch a workspace's agent terminal and type into it",
  usage: 'orca terminal attach [--terminal <handle> | --worktree <selector>] [--banner <text>]',
  allowedFlags: [...GLOBAL_FLAGS, 'terminal', 'worktree', 'banner'],
  examples: ['orca terminal attach --worktree branch:my-branch --banner "Running on Mac mini"'],
  notes: [
    'Needs an interactive terminal. Ctrl-] stops watching; the agent keeps running.',
    'With several agents it lists them and stops: name one with --terminal.'
  ]
}
