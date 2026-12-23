import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const TERMINAL_DISMISS_COMMAND_SPEC: CommandSpec = {
  path: ['terminal', 'dismiss'],
  summary: "Clear a workspace's finished agent rows from its sidebar card",
  usage: 'orca terminal dismiss --worktree <selector> --all-done [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'all-done'],
  notes: [
    'Removes Done agent rows from the workspace card; terminals, processes and saved sessions are untouched.',
    '`terminal close` frees a PTY but keeps its Done row; run this afterwards to clear the row too.'
  ],
  examples: [
    'orca terminal dismiss --worktree active --all-done',
    'orca terminal dismiss --worktree path:/repo/feature --all-done --json'
  ]
}
