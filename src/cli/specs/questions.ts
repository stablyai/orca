import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

const QUESTION_NOTES = [
  'Run from an agent session in an Orca terminal pane or chat on this computer. Your owner answers in Orca; the answer reaches you as mail from orca:questions, which `orca orchestration check` reads.',
  '--context-file and --note-file read a file or - (stdin), so quotes and backticks need no escaping.'
]

export const QUESTION_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['question', 'add'],
    summary: 'Ask your owner something that can wait, and keep working',
    rootHelp: { section: 'Agent Sessions' },
    usage:
      'orca question add --title <question> [--context <markdown> | --context-file <path>] [--option <label>[ | <detail>]]... [--recommended <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'title', 'context', 'context-file', 'option', 'recommended'],
    repeatableFlags: ['option'],
    notes: [
      ...QUESTION_NOTES,
      'Prints the question id. Do not wait for the answer: carry on with other work, or finish your turn.',
      '--title is the question itself (up to 200 characters); --context is what your owner needs to decide (up to 20000). Each --option is a quick-reply button; --recommended is the number of the one you suggest, counting from 1.'
    ],
    examples: [
      "orca question add --title 'Merge without the review?' --context 'The reviewer is out until Monday.' --option 'Merge now' --option 'Wait for Monday' --recommended 2"
    ]
  },
  {
    path: ['question', 'update'],
    summary: 'Change a question that is still waiting for an answer',
    rootHelp: { section: 'Agent Sessions' },
    usage:
      'orca question update <id> [--title <question>] [--context <markdown> | --context-file <path>] [--option <label>[ | <detail>]]... [--recommended <n>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'id',
      'title',
      'context',
      'context-file',
      'option',
      'recommended'
    ],
    repeatableFlags: ['option'],
    positionalArgs: ['id'],
    notes: [
      ...QUESTION_NOTES,
      'Name only what changes. Giving any --option replaces all the options (and --recommended), not adds to them, and --recommended works only together with the full --option list, so changing the recommendation resends every option; an empty --context clears it.',
      'Only your own question, and only while it is waiting: once answered or removed it stays as it was, so ask again with `orca question add`.'
    ]
  },
  {
    path: ['question', 'remove'],
    summary: 'Remove a question once you recorded its answer, or no longer need it',
    rootHelp: {
      section: 'Agent Sessions',
      summary: 'Remove a question once you recorded its answer'
    },
    usage: 'orca question remove <id> [--note <text> | --note-file <path>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'note', 'note-file'],
    positionalArgs: ['id'],
    notes: [
      ...QUESTION_NOTES,
      'Only your own questions. A removed question stays in `orca question list --all` as history.'
    ]
  },
  {
    path: ['question', 'list'],
    summary: 'List your questions that are waiting or answered',
    rootHelp: { section: 'Agent Sessions' },
    usage: 'orca question list [--all] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'all'],
    notes: [
      ...QUESTION_NOTES,
      '--all also lists the questions you removed. An answered question shows its answer until you remove it.'
    ]
  }
]
