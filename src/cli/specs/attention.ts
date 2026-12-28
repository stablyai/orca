import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'

export const ATTENTION_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['attention', 'set'],
    summary: "Ask for the person on an agent's terminal",
    rootHelp: { section: 'Terminals' },
    usage: 'orca attention set [--terminal <handle>] [--label <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'terminal', 'label'],
    notes: [
      "For hooks and scripts that know the person is needed when the agent's own state does not say so, such as a question asked in plain text.",
      "Shows the label on the agent's row, marks the workspace unread and sends a notification. The agent's state does not change, so orca terminal send still works.",
      'A permission or question prompt of the agent itself is shown instead while it is open.',
      'The next prompt sent in that terminal clears it. Setting it again replaces the label and notifies again.',
      'Without --terminal it is the terminal the command runs in, or the active one outside Orca.'
    ],
    examples: ['orca attention set --label "2 decisions, 1 to do"']
  },
  {
    path: ['attention', 'clear'],
    summary: 'Take back orca attention set',
    rootHelp: { section: 'Terminals' },
    usage: 'orca attention clear [--terminal <handle>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'terminal'],
    examples: ['orca attention clear --terminal term_abc123 --json']
  }
]
