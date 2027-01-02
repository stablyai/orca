import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'

export const QUESTION_ADD_COMMAND_SPEC: CommandSpec = {
  path: ['question', 'add'],
  summary: 'Leave your user a question in Activity and keep working',
  rootHelp: { section: 'Agents' },
  usage:
    "orca question add --title <question> [--context <text>] [--option '<choice> | <consequence>']... [--recommended <n>] [--json]",
  allowedFlags: [...GLOBAL_FLAGS, 'title', 'context', 'option', 'recommended'],
  repeatableFlags: ['option'],
  notes: [
    "Run it from an agent in an Orca terminal: the question shows in Activity on that terminal's Orca host, with the agent and its workspace, and stays until your user clears it. A bot chat asks with `orca bot item set --status needs-you --ask` instead.",
    'Each --option is one choice; text after | says what that choice leads to. --recommended counts options from 1.'
  ],
  examples: [
    "orca question add --title 'Merge without the review?' --context 'The reviewer is out until Monday.' --option 'Merge now | Ships today' --option 'Wait for Monday' --recommended 2"
  ]
}
