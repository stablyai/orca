import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const CHAT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['chat', 'set-agent'],
    summary: 'Set the agent and model for an idle local chat without sending a message',
    rootHelp: { section: 'Chats' },
    usage:
      'orca chat set-agent --session <id> --agent <agent> --model <id> [--effort <level>] [--update-bot-default] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'session', 'agent', 'model', 'effort', 'update-bot-default'],
    booleanFlags: ['update-bot-default'],
    notes: [
      'Use orca agent models --agent <agent> to find model IDs and effort levels.',
      'Switching agents in your Home Chat requires --update-bot-default and changes the bot’s default agent and launch options. Same-agent edits affect only this chat.'
    ],
    examples: [
      'orca chat set-agent --session <sessionId> --agent codex --model gpt-5.4 --effort high'
    ]
  },
  {
    path: ['chat', 'rename'],
    summary: 'Rename a chat tab',
    rootHelp: { section: 'Chats' },
    usage: 'orca chat rename [--session <id>] --name <text> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'session', 'name'],
    notes: [
      '--session takes the chat session id `orca agent launch` prints, the `orca_session_id:` ID `orca agent list` prints, or a copied chat tab ID. Run inside a chat, it defaults to that chat; with --environment it is required.',
      'The name shows in the tab, the sidebar, Session History and on paired phones, the same as renaming the tab by hand.'
    ],
    examples: [
      'orca chat rename --name "Migrate auth to OAuth"',
      'orca chat rename --session <sessionId> --name "Release notes" --json'
    ]
  }
]
