import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const TERMINAL_SET_GROUP_COMMAND_SPEC: CommandSpec = {
  path: ['terminal', 'set-group'],
  summary: 'Put a terminal tab in a named tab group, or take it out',
  rootHelp: { section: 'Terminals' },
  usage: 'orca terminal set-group [--terminal <handle>] [--group <name>] [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'terminal', 'group'],
  notes: [
    'A tab group is a named set of tabs in one pane, shown as a colored label before them in its tab strip. The tab joins the group with this name in its pane, which is made when the pane has none.',
    'Omit --group to take the tab out of its group.'
  ],
  examples: [
    'orca terminal set-group --terminal term_abc123 --group "Run 7 workers"',
    'orca terminal set-group --terminal term_abc123 --json'
  ]
}
