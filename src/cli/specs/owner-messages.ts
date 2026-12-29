import { OWNER_MESSAGE_LIMITS, type OwnerMessageKind } from '#shared/owner-messages/owner-message'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

const AGENT_NOTE =
  'Run it from an agent in an Orca terminal pane or chat on this computer: one Orca launched, or one typed into an Orca terminal by hand (macOS and Linux) that runs this command itself. A plain shell, or a program started from the pane before or beside the agent, is refused. Your owner reads it in Activity.'

function specsFor(
  kind: OwnerMessageKind,
  words: { add: string; remove: string; addNote: string; example: string }
): CommandSpec[] {
  return [
    {
      path: [kind, 'add'],
      summary: words.add,
      rootHelp: { section: 'Agent Sessions' },
      usage: `orca ${kind} add --title <text> [--body <markdown> | --body-file <path|->] [--json]`,
      allowedFlags: [...GLOBAL_FLAGS, 'title', 'body', 'body-file'],
      notes: [AGENT_NOTE, words.addNote],
      examples: [words.example]
    },
    {
      path: [kind, 'list'],
      summary: `List your ${kind}s that are still open`,
      usage: `orca ${kind} list [--json]`,
      allowedFlags: [...GLOBAL_FLAGS],
      notes: [AGENT_NOTE]
    },
    {
      path: [kind, 'remove'],
      summary: words.remove,
      usage: `orca ${kind} remove <id> [--json]`,
      allowedFlags: [...GLOBAL_FLAGS, 'id'],
      positionalArgs: ['id'],
      notes: [AGENT_NOTE]
    }
  ]
}

export const OWNER_MESSAGE_COMMAND_SPECS: CommandSpec[] = [
  ...specsFor('question', {
    add: 'Ask your owner something that can wait, and keep working',
    remove: 'Remove a question once it is answered or no longer matters',
    addNote: `Prints the id. Do not wait: carry on with other work. Your owner answers in this chat or terminal; remove the question then. You can keep up to ${OWNER_MESSAGE_LIMITS.openPerAuthor} questions and notes open at once.`,
    example:
      "orca question add --title 'Merge without the review?' --body 'The reviewer is out until Monday. I suggest waiting.'"
  }),
  ...specsFor('note', {
    add: 'Leave your owner news that needs no answer',
    remove: 'Remove a note that is no longer true',
    addNote: `Prints the id. The note stays until your owner clears it. You can keep up to ${OWNER_MESSAGE_LIMITS.openPerAuthor} questions and notes open at once.`,
    example:
      "orca note add --title 'The nightly export works again' --body 'The token had expired; I renewed it.'"
  })
]
