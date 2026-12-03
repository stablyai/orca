import type { CommandSpec } from '../discovery/command-spec'
import { LOCAL_COMMAND_FLAGS } from '../arguments/args'

export const WINDOW_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['window', 'list'],
    summary: 'List open Orca desktop windows',
    usage: 'orca window list [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    notes: [
      'Lists the main window and any popped-out project or workspace windows, along with focus and claim metadata.'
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
  }
]
