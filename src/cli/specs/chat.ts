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
    summary: 'Close chat tabs (reversible; history is kept)',
    usage: 'orca chat close --session <id>[,<id>...] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'session'],
    notes: [
      '--session takes one or more chat session ids, comma-separated; an `orca_session_id:` prefix is accepted. Prints one line per id: closed, not found, or refused (with the runtime error). Exits 1 if any id was not closed.',
      'Closing is the same as the tab X in the Orca UI: the chat stays in Session History. Nothing is deleted.'
    ],
    examples: [
      'orca chat close --session <sessionId>',
      'orca chat close --session <id1>,<id2> --json'
    ]
  }
]
