import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const FILE_OPEN_SYMLINK_HINT =
  "Check where symlinks or Windows junctions lead. To open a trusted file outside the host's allowed directories, select it yourself in the desktop app on that host."

export const FILE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['file', 'open'],
    summary:
      'Open a file as a tab in its worktree without changing your view; --focus brings you to it',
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
      'The path may be relative to the selected worktree or an absolute path inside that worktree. A leading ./ or ../ resolves from the current directory locally. When --worktree is omitted, local CLI calls infer the current Orca worktree from cwd.',
      FILE_OPEN_SYMLINK_HINT,
      'A server with no app window (`orca serve`, orcad) cannot open tabs, so this fails with renderer_unavailable and opens nothing.'
    ],
    examples: [
      'orca file open src/App.tsx',
      'orca file open src/App.tsx --line 42 --column 7 --focus',
      'orca file open --path docs/readme.md --worktree active --focus'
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
    usage:
      'orca file diff <path> [--staged] [--preview] [--worktree <selector>] [--focus] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'path', 'staged', 'preview', 'worktree', 'focus'],
    booleanFlags: ['preview'],
    positionalArgs: ['path'],
    notes: [
      'The file opens as a tab in that worktree without changing what you are looking at, even in the worktree on screen. --focus brings you to it; agents should pass --focus only when the user asked to see the file.',
      'Diffs default to unstaged changes. Pass --staged to open the staged source-control diff.',
      '--preview opens the diff in the preview tab, replacing the file shown there. A diff already open in a permanent tab stays permanent. It opens a permanent tab when Preview tabs is off in Settings, on a server with no app window, and on older hosts.',
      'The path may be relative to the selected worktree or an absolute path inside that worktree. A leading ./ or ../ resolves from the current directory locally.'
    ],
    examples: [
      'orca file diff src/App.tsx',
      'orca file diff src/App.tsx --preview --focus',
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
