import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BROWSER_TAB_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['browser', 'tab', 'list'],
    retiredPaths: [['tab', 'list']],
    summary: 'List open browser tabs',
    usage:
      'orca browser tab list [--worktree <selector|all>] [--floating] [--show-profile] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'floating', 'show-profile'],
    booleanFlags: ['floating'],
    notes: [
      'Without --worktree, lists the current worktree, or every worktree when none resolves. Pass --worktree all to list every worktree, or --floating to list only the Floating Workspace.'
    ]
  },
  {
    path: ['browser', 'tab', 'show'],
    retiredPaths: [['tab', 'show']],
    summary: 'Show one browser tab by page id',
    usage: 'orca browser tab show --page <id> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'page', 'worktree']
  },
  {
    path: ['browser', 'tab', 'annotations'],
    retiredPaths: [['tab', 'annotations']],
    summary: "Show the notes the user left on a browser tab and hasn't sent yet",
    usage: 'orca browser tab annotations [--page <id>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'page', 'worktree']
  },
  {
    path: ['browser', 'tab', 'current'],
    retiredPaths: [['tab', 'current']],
    summary: 'Show the current browser tab',
    usage: 'orca browser tab current [--worktree <selector|all>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['browser', 'tab', 'switch'],
    retiredPaths: [['tab', 'switch']],
    summary: 'Switch the active browser tab',
    usage:
      'orca browser tab switch (--index <n> | --page <id>) [--worktree <selector>] [--floating] [--focus] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'index', 'page', 'worktree', 'floating', 'focus'],
    booleanFlags: ['floating']
  },
  {
    path: ['browser', 'tab', 'create'],
    retiredPaths: [['tab', 'create']],
    summary: 'Create a new browser tab in the current worktree',
    usage:
      'orca browser tab create [--url <url>] [--worktree <selector>] [--floating] [--profile <id>] [--split <right|left|down|up>] [--headless] [--focus] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'url',
      'worktree',
      'floating',
      'profile',
      'split',
      'headless',
      'focus'
    ],
    booleanFlags: ['headless', 'floating'],
    notes: [
      "The tab opens behind the visible one; --focus shows it in its worktree without switching worktrees. On a Linux server, WSL or SSH host, the tab opens on the Orca desktop that shows that host's tabs, and the command fails when none can. --headless opens it in the host's own headless browser instead, which no desktop or phone shows.",
      '--floating opens the tab in the Floating Workspace, the panel that holds tabs outside any worktree; --focus shows it there the same way. It fails when the Floating Workspace is disabled on that host.'
    ]
  },
  {
    path: ['browser', 'tab', 'close'],
    retiredPaths: [['tab', 'close']],
    destructive: true,
    summary: 'Close a browser tab',
    usage: 'orca browser tab close [--index <n>] [--worktree <selector>] [--floating] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'index', 'worktree', 'floating'],
    booleanFlags: ['floating']
  }
]
