import { OWNER_MESSAGE_LIMITS } from '#shared/owner-messages/owner-message'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

const AGENT_NOTE =
  'Run it from an agent in an Orca terminal pane or chat on this computer: one Orca launched, or one typed into an Orca terminal by hand (macOS and Linux) that runs this command itself. A plain shell, or a program started from the pane before or beside the agent, is refused.'

const QUESTION_NOTES = [
  `${AGENT_NOTE} Your owner answers in Activity. Orca sends a notice from orca:questions, and \`orca orchestration check\` shows the answer to the agent that asked, not to other readers of the pane's mail. It is not a secret from other programs you run.`,
  '--context-file and --note-file read a file or - (stdin), so quotes and backticks need no escaping. --body and --body-file are the same as --context and --context-file.'
]

const NOTE_NOTES = [
  `${AGENT_NOTE} A note is news for your owner to read in Activity; it asks nothing and sends you no mail. To ask something, use \`orca question add\`.`,
  '--body-file reads a file or - (stdin), so quotes and backticks need no escaping.'
]

const QUESTION_TEXT_FLAGS = ['context', 'context-file', 'body', 'body-file'] as const
const QUESTION_TEXT_USAGE = '[--context <markdown> | --context-file <path|->]'
const REPLY_USAGE = "[--option '<choice> | <consequence>']... [--recommended <n>]"

export const OWNER_MESSAGE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['question', 'add'],
    summary: 'Ask your owner something that can wait, and keep working',
    rootHelp: { section: 'Agent Sessions' },
    usage: `orca question add --title <question> ${QUESTION_TEXT_USAGE} ${REPLY_USAGE} [--json]`,
    allowedFlags: [...GLOBAL_FLAGS, 'title', ...QUESTION_TEXT_FLAGS, 'option', 'recommended'],
    repeatableFlags: ['option'],
    notes: [
      ...QUESTION_NOTES,
      `Prints the question id. Do not wait for the answer: carry on with other work, or finish your turn. You can keep up to ${OWNER_MESSAGE_LIMITS.openPerAuthor} questions and notes open at once.`,
      `--title is the question itself (up to ${OWNER_MESSAGE_LIMITS.title} characters); --context is what your owner needs to decide. Each --option is a quick-reply button, its choice before the bar and what it leads to after; --recommended is the number of the one you suggest, counting from 1.`
    ],
    examples: [
      "orca question add --title 'Merge without the review?' --context 'The reviewer is out until Monday.' --option 'Merge now | ships today, unreviewed' --option 'Wait for Monday' --recommended 2"
    ]
  },
  {
    path: ['question', 'update'],
    summary: 'Change a question that is still waiting for an answer',
    usage: `orca question update <id> [--title <question>] ${QUESTION_TEXT_USAGE} ${REPLY_USAGE} [--json]`,
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'title', ...QUESTION_TEXT_FLAGS, 'option', 'recommended'],
    repeatableFlags: ['option'],
    positionalArgs: ['id'],
    notes: [
      ...QUESTION_NOTES,
      'Name only what changes. Any --option replaces all the options (and --recommended); an empty --context clears it. An answer your owner typed for the old wording is refused, and they see the new one.',
      'Only your own question, and only while it is waiting: once answered or removed it stays as it was, so ask again with `orca question add`.'
    ]
  },
  {
    path: ['question', 'remove'],
    summary: 'Remove a question once you recorded its answer, or no longer need it',
    usage: 'orca question remove <id> [--note <text> | --note-file <path|->] [--json]',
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
    usage: 'orca question list [--all] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'all'],
    notes: [
      ...QUESTION_NOTES,
      '--all also lists the questions removed. An answered question shows its answer until you remove it.'
    ]
  },
  {
    path: ['note', 'add'],
    summary: 'Leave your owner news that needs no answer',
    rootHelp: { section: 'Agent Sessions' },
    usage: 'orca note add --title <news> [--body <markdown> | --body-file <path|->] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'title', 'body', 'body-file'],
    notes: [
      ...NOTE_NOTES,
      `Prints the note id. --title is the news in one line (up to ${OWNER_MESSAGE_LIMITS.title} characters); --body is the detail. You can keep up to ${OWNER_MESSAGE_LIMITS.openPerAuthor} questions and notes open at once.`
    ],
    examples: [
      "orca note add --title 'The nightly export works again' --body 'The token had expired; I renewed it.'"
    ]
  },
  {
    path: ['note', 'update'],
    summary: 'Change a note your owner has not read yet',
    usage:
      'orca note update <id> [--title <news>] [--body <markdown> | --body-file <path|->] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'title', 'body', 'body-file'],
    positionalArgs: ['id'],
    notes: [
      ...NOTE_NOTES,
      'Name only what changes; an empty --body clears it. Only your own note, and only until your owner reads it: after that, add a new note.'
    ]
  },
  {
    path: ['note', 'remove'],
    summary: 'Take back a note you no longer want your owner to read',
    usage: 'orca note remove <id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id'],
    positionalArgs: ['id'],
    notes: [...NOTE_NOTES, 'Only your own notes. A removed note stays in `orca note list --all`.']
  },
  {
    path: ['note', 'list'],
    summary: 'List your notes your owner has not read yet',
    usage: 'orca note list [--all] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'all'],
    notes: [...NOTE_NOTES, '--all also lists the notes your owner read and the ones removed.']
  }
]
