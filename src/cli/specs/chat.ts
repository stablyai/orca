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
    path: ['chat', 'close'],
    summary: 'Close chat tabs (history is kept; a running turn ends)',
    usage: 'orca chat close --session <id>[,<id>...] [--force] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'session', 'force'],
    notes: [
      '--session takes one or more chat session ids, comma-separated; an `orca_session_id:` prefix is accepted. Prints one line per id: closed, not found, skipped (working), or refused (with the reason). Exits 1 if any id was not closed.',
      'Closing is the same as the tab X in the Orca UI: the chat stays in Session History and nothing is deleted, but a turn in progress ends.',
      'A chat that is working or blocked is skipped, and so is the chat this command runs in; pass --force to close them anyway.'
    ],
    examples: [
      'orca chat close --session <sessionId>',
      'orca chat close --session <id1>,<id2> --json',
      'orca chat close --session <sessionId> --force'
    ]
  }
]
