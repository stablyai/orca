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
    summary: 'Close chat tabs (history is kept; a running turn ends, except for bots)',
    usage: 'orca chat close --session <id>[,<id>...] [--force] [--dry-run] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'session', 'force', 'dry-run'],
    notes: [
      '--session takes one or more chat session ids, comma-separated; an `orca_session_id:` prefix is accepted, and a chat that was `/clear`ed is found by its original id. Prints one line per id: closed, would close, not found, skipped (<reason>) or refused (<reason>).',
      "Closing is the same as the tab X in the Orca UI: the chat stays in Session History and nothing is deleted, but a turn in progress ends. A bot's chat is the exception, even with --force: its tab closes and the turn keeps running in the bot's Activity.",
      'The host skips a chat that is not open (unless a closed tab left its agent running: then the shutdown is retried), a chat whose tab was replaced while closing, and a chat that is working, blocked or waiting for a person. It refuses a terminal agent (not a chat) and the chat this command runs in. --force closes the busy chats and your own chat anyway.',
      '--dry-run runs the same checks on the host, including work it has accepted but not yet recorded, and closes nothing: it reports closed ids as "would close".',
      "Own-chat guard: on a paired host the request carries no caller identity, so the CLI itself refuses the session id in its own ORCA_AGENT_SESSION_ID (unless --force). It matches that id literally; a /clear'd ancestor id of your own chat, or a chat run from a shell outside the chat, is not caught there. Local runs are checked by the host.",
      'Exit code: 1 if any id was not closed. With --dry-run, 1 only if an id is not found or would be refused; ids that would be skipped exit 0.'
    ],
    examples: [
      'orca chat close --session <sessionId>',
      'orca chat close --session <id1>,<id2> --json',
      'orca chat close --session <sessionId> --dry-run',
      'orca chat close --session <sessionId> --force'
    ]
  }
]
