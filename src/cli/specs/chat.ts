import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const CHAT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['chat', 'attach'],
    summary: 'Attach an interactive terminal view to a live Orca Chat session',
    rootHelp: { section: 'Chats' },
    usage: 'orca chat attach <session-id>',
    allowedFlags: [...GLOBAL_FLAGS, 'session'],
    positionalArgs: ['session'],
    notes: [
      'Streams live output, tool calls, and interactive approval/question prompts synced with Orca Desktop and Mobile.',
      'Pass an Orca session ID from `orca agent list` (orca_session_id:... or bare id). Works locally and with --environment <host>.',
      'Inside the session: Enter sends (queues while busy), `/now <msg>` or Alt+Enter steers immediately, Ctrl+J inserts a newline, Ctrl+C stops an active turn (or detaches when idle), and Ctrl+D detaches without stopping the chat.'
    ],
    examples: [
      'orca chat attach orca_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595',
      'orca chat attach orca_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595 --environment my-remote'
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
