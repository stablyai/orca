import type { CommandSpec } from '../discovery/command-spec'
import { LOCAL_COMMAND_FLAGS } from '../arguments/args'

export const WINDOW_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['window', 'list'],
    summary: 'List open Orca desktop windows',
    usage: 'orca window list [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    notes: [
      'Lists the main window and any popped-out project, bot, workspace or tab windows, along with focus and claim metadata.'
    ],
    examples: ['orca window list', 'orca window list --json']
  },
  {
    path: ['window', 'focus'],
    summary: 'Focus an Orca desktop window (or reopen the main window)',
    usage: 'orca window focus <window> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'window'],
    positionalArgs: ['window'],
    notes: [
      'Accepts "main", a window key (or unique prefix), or a unique window title from `orca window list`.'
    ],
    examples: ['orca window focus main', 'orca window focus acme-api', 'orca window focus <key>']
  },
  {
    path: ['tab', 'move'],
    summary:
      'Move a workspace tab into a split pane, to a window of its own, another window of its workspace, or back',
    usage:
      'orca tab move --tab <id> (--split <right|left|down|up> [--of <id>] | --new-window | --window <window> | --back) [--focus] [--json]',
    allowedFlags: [
      ...LOCAL_COMMAND_FLAGS,
      'tab',
      'split',
      'of',
      'new-window',
      'window',
      'back',
      'focus'
    ],
    booleanFlags: ['new-window', 'back', 'focus'],
    valueFlags: ['tab', 'split', 'of'],
    notes: [
      "Window and split moves take terminal, editor, chat and browser tabs. --tab and --of take the `tab <id>` shown by `orca terminal list`, a terminal handle, any browser page id from `orca tab list`, or the id from the tab menu's Copy Tab ID (a chat takes the whole Copy Tab ID block).",
      "--split always opens a new pane beside the group holding --of (default: the tab's own group). It does not take --focus.",
      '--window accepts a window key, a unique key prefix or a unique title from `orca window list`; it must be the workspace window or one of its tab windows. --back returns the tab to its workspace window.',
      'The tab moves without raising any window; --focus brings its new window forward.'
    ],
    examples: [
      'orca tab move --tab <id> --split right',
      'orca tab move --tab <id> --split down --of <id>',
      'orca tab move --tab <id> --new-window',
      'orca tab move --tab <id> --window <key>',
      'orca tab move --tab <id> --back'
    ]
  }
]
