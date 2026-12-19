import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const TERMINAL_ATTACH_COMMAND_SPEC: CommandSpec = {
  path: ['terminal', 'attach'],
  summary: 'Attach this terminal to a live Orca terminal, like `screen -r`',
  usage: 'orca terminal attach [--terminal <handle>] [--read-only]',
  allowedFlags: [...GLOBAL_FLAGS, 'terminal', 'read-only'],
  notes: [
    'For people at a keyboard, not agents: it needs an interactive terminal and refuses --json. Agents use `orca terminal read` and `orca terminal send`.',
    'Shows the current screen, then live output; keystrokes go to the terminal. Detach with Ctrl-\\ then q; Ctrl-\\ twice sends one Ctrl-\\. Detaching never stops the process.',
    "While attached and typing, the terminal takes this window's size, as typing in an Orca pane does; typing in the Orca pane takes it back, and detaching returns it to the pane.",
    '--read-only only watches: keys other than the detach sequence are ignored and the size is left alone.',
    'The Orca pane keeps showing the terminal. Another client typing at the same time types into the same process.',
    'Works with --environment for terminals on a paired host. Refuses to attach a terminal to itself.'
  ],
  examples: [
    'orca terminal attach --terminal term_abc123',
    'orca terminal attach --terminal term_abc123 --read-only',
    'orca terminal attach --environment build-server --terminal term_abc123'
  ]
}
