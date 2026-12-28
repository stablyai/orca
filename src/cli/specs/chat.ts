import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const CHAT_COMMAND_SPECS: CommandSpec[] = [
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
  },
  {
    path: ['chat', 'focus'],
    summary: 'Ask Orca to show a chat tab',
    rootHelp: { section: 'Chats' },
    usage: 'orca chat focus [--session <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'session'],
    notes: [
      "--session takes a chat's Orca session id, the `orcaSessionId` `orca agent list` prints. Run inside a chat, it defaults to that chat; with --environment it is required.",
      "It asks Orca's window to show the chat's workspace and tab; agents should run it only when the user asked to switch. `navigated: false` means the tab is not open, the window did not move to it, or a newer focus request won."
    ],
    examples: [
      'orca chat focus --session <sessionId>',
      'orca chat focus --session <sessionId> --json'
    ]
  }
]
