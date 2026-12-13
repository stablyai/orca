import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const CHAT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['chat', 'rename'],
    summary: 'Rename a chat tab',
    usage: 'orca chat rename [--session <id>] --name <text> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'session', 'name'],
    notes: [
      '--session takes the chat session id `orca agent launch` prints. Run inside a chat, it defaults to that chat; with --environment it is required.',
      'The name shows in the tab, the sidebar, Session History and on paired phones, the same as renaming the tab by hand.'
    ],
    examples: [
      'orca chat rename --name "Migrate auth to OAuth"',
      'orca chat rename --session <sessionId> --name "Release notes" --json'
    ]
  },
  {
    path: ['chat', 'model'],
    summary: "Show or change one chat's model and effort",
    usage:
      'orca chat model [--session <id>] [--model <id>] [--effort <level>] [--agent <id> --text <message>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'session', 'model', 'effort', 'agent', 'text'],
    notes: [
      '--session takes the chat session id `orca agent launch` prints. Run inside a chat, it defaults to that chat; with --environment it is required.',
      'With no other flag it prints the model and effort the chat runs and the models it offers, each with its effort levels.',
      "--model and --effort change only this chat, from its next turn, like a pick in the chat's composer; a running turn is not interrupted. A bot's defaults and new chats keep theirs. A flag left out keeps its value, and a --model whose levels lack the chat's effort is refused until you pass --effort.",
      "--agent naming another agent moves the chat to it with --text as the next message, as the composer does: after any running turn, Orca carries the conversation over to the new agent. --model and --effort then pick the new agent's model, checked against its model list; left out, it starts on its default."
    ],
    examples: [
      'orca chat model --session <sessionId> --json',
      'orca chat model --session <sessionId> --model gpt-5.5 --effort high',
      'orca chat model --session <sessionId> --agent claude --model claude-opus-5-5 --effort xhigh --text "Continue from here."'
    ]
  }
]
