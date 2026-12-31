import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'

export const CHAT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['chat', 'list'],
    summary: 'List native chat threads in the sidebar',
    rootHelp: { section: 'Chats' },
    usage: 'orca chat list [--worktree <selector>] [--include-archived] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'include-archived'],
    notes: [
      'Lists native chat threads visible in the sidebar on the targeted host, including closed-tab threads that still appear in the sidebar.',
      'Pass --worktree <selector> to narrow results to one worktree or folder workspace. Pass --include-archived to include archived (Done) threads, including auto-archived ephemeral chats.',
      'JSON output includes per-thread metadata: sessionId, worktreeId, provider, title, openTab, archived, ephemeral, launchedByAgent, parentSessionId, updatedAt, and lastActivityAt.'
    ],
    examples: [
      'orca chat list --json',
      'orca chat list --worktree active --json',
      'orca chat list --worktree id:<worktreeId> --include-archived --json'
    ]
  },
  {
    path: ['chat', 'archive'],
    summary: 'Archive (mark done) a sidebar chat thread',
    rootHelp: { section: 'Chats' },
    usage: 'orca chat archive --session <id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'session'],
    notes: [
      'Performs the same action as clicking the sidebar row Done/Archive (✓) button: marks the thread archived and closes its idle tab without deleting the worktree or conversation history.',
      'Refuses if the chat is currently running or waiting on user input. Use `orca chat unarchive --session <id>` to restore it to the sidebar.',
      '--session takes the chat session id `orca agent launch` prints, the `orca_session_id:` ID `orca chat list` or `orca agent list` prints, or a copied chat tab ID.'
    ],
    examples: [
      'orca chat archive --session <sessionId> --json',
      'orca chat archive --session orca_session_id:<sessionId>'
    ]
  },
  {
    path: ['chat', 'unarchive'],
    summary: 'Restore an archived chat thread to the sidebar',
    rootHelp: { section: 'Chats' },
    usage: 'orca chat unarchive --session <id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'session'],
    notes: [
      'Restores an archived (Done) native chat thread back to the active sidebar list, including ephemeral chats that were auto-archived after settling.',
      '--session takes a bare session id, an `orca_session_id:<id>` address, or a copied chat tab ID.'
    ],
    examples: [
      'orca chat unarchive --session <sessionId> --json',
      'orca chat unarchive --session orca_session_id:<sessionId>'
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
