import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const TERMINAL_CLOSE_COMMAND_SPEC: CommandSpec = {
  path: ['terminal', 'close'],
  destructive: true,
  summary: 'Close one terminal, its whole tab, or every terminal in a workspace',
  rootHelp: {
    section: 'Terminals',
    order: 2,
    summary: 'Close one terminal, its whole tab with --tab, or all in a worktree'
  },
  usage:
    'orca terminal close ([--terminal <handle>] [--tab] | --worktree <selector> --all [--require-no-live-sessions] [--expect-instance <id>] [--expect-revision <token>] [--expect-unpinned]) [--json]',
  allowedFlags: [
    ...GLOBAL_FLAGS,
    'terminal',
    'tab',
    'worktree',
    'all',
    'expect-instance',
    'expect-revision',
    'expect-unpinned',
    'require-no-live-sessions'
  ],
  notes: [
    'Cleanup conditions apply only with --all. They keep live terminals open and refuse when activity or unsaved edits cannot be ruled out.',
    'Without --all, closes one terminal pane/session; add --tab to close its whole tab.',
    'For a terminal that has exited, --tab closes the tab only when every other terminal in it is confirmed ended; otherwise it fails with terminal_tab_live and stops nothing. If none is running, close each terminal without --tab.',
    'With --worktree <selector> --all, stops every terminal process owned by that workspace and durably removes its terminal tabs, layouts, and resume records.',
    'Use workspace Sleep when the terminals and agent sessions should resume later.',
    'If --all cannot confirm that every process stopped, treat them as possibly still running: do not report them stopped or retry against another host.'
  ],
  examples: [
    'orca terminal close --terminal term_abc123',
    'orca terminal close --terminal term_abc123 --tab --json',
    'orca terminal close --worktree active --all --json'
  ]
}
