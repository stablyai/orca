import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const FILE_OPEN_SYMLINK_HINT =
  "Check where symlinks or Windows junctions lead. To open a trusted file outside the host's allowed directories, select it yourself in the desktop app on that host."

export const FILE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['file', 'open'],
    summary:
      'Open a file as a tab in the selected workspace without changing your view; --focus brings you to it',
    rootHelp: {
      section: 'Files',
      summary: 'Open a file as a tab, view stays put (--focus brings you to it)'
    },
    usage:
      'orca file open <path> [--line <n> [--column <n>]] [--worktree <selector>] [--focus] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'path', 'line', 'column', 'worktree', 'focus'],
    positionalArgs: ['path'],
    notes: [
      '--line and --column use 1-based positions; --column requires --line. Without --focus, the position is applied when you select the file. Markdown opens in source view for positioning. Older hosts open the file without positioning.',
      'The file opens as a tab in that worktree without changing what you are looking at, even in the worktree on screen. --focus brings you to it; agents should pass --focus only when the user asked to see the file.',
      'A relative path names a file in the selected worktree. An absolute path names an original file on the selected workspace’s host and can open beside it when allowed by that host. A leading ./ or ../ resolves from the current directory locally. Local calls without --worktree infer the current Orca worktree from cwd. Paired calls require --worktree.',
      'If the host says a file needs its owning workspace, pass that workspace’s selector to --worktree.',
      FILE_OPEN_SYMLINK_HINT,
      'On a windowless server, the tab appears in connected clients. Older servers may return renderer_unavailable.'
    ],
    examples: [
      'orca file open src/App.tsx',
      'orca file open src/App.tsx --line 42 --column 7 --focus',
      'orca file open --path docs/readme.md --worktree active --focus',
      'orca file open /workspaces/shared/report.txt --worktree name:review --json'
    ]
  },
  {
    path: ['file', 'diff'],
    summary:
      'Open a file diff as a tab in its worktree without changing your view; --focus brings you to it',
    rootHelp: {
      section: 'Files',
      summary: 'Open a file diff as a tab, view stays put (--focus brings you to it)'
    },
    usage: 'orca file diff <path> [--staged] [--worktree <selector>] [--focus] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'path', 'staged', 'worktree', 'focus'],
    positionalArgs: ['path'],
    notes: [
      'The file opens as a tab in that worktree without changing what you are looking at, even in the worktree on screen. --focus brings you to it; agents should pass --focus only when the user asked to see the file.',
      'Diffs default to unstaged changes. Pass --staged to open the staged source-control diff.',
      'The path may be relative to the selected worktree or an absolute path inside that worktree. A leading ./ or ../ resolves from the current directory locally.'
    ],
    examples: [
      'orca file diff src/App.tsx',
      'orca file diff --path package.json --staged --worktree branch:feature'
    ]
  },
  {
    path: ['file', 'open-changed'],
    summary:
      'Open all git-changed files as tabs without changing your view; --focus brings you to them',
    rootHelp: {
      section: 'Files',
      summary: 'Open changed files as tabs, view stays put (--focus brings you there)'
    },
    usage:
      'orca file open-changed [--mode edit|diff|both] [--worktree <selector>] [--focus] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'mode', 'worktree', 'focus'],
    notes: [
      'The files open as tabs in that worktree without changing what you are looking at, even in the worktree on screen. --focus brings you to them; agents should pass --focus only when the user asked to see the files.',
      'For v1, changed files come from git status for the selected worktree.',
      'The default mode is diff. Edit mode skips deleted files because there is no file to open.'
    ],
    examples: [
      'orca file open-changed',
      'orca file open-changed --mode both',
      'orca file open-changed --mode diff --worktree active'
    ]
  }
]
