import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const CHAT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['chat', 'hand-back'],
    summary: 'Return a summary from this chat to its parent',
    rootHelp: { section: 'Chats' },
    usage:
      'orca chat hand-back --summary-file <path|-> [--parent <chat-id>] [--close] [--retry-request <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'summary-file', 'parent', 'close', 'retry-request'],
    booleanFlags: ['close'],
    notes: [
      'Run inside a structured child chat on its own host. Selects the single open chat in its recorded parent workspace. Delivery follows that chat ID even if its tab moves after selection. Use --parent to name an exact chat, including for a sibling or a chat without a workspace parent.',
      'The parent accepts the summary into its conversation or queue. After acceptance the child title gets a Handed back prefix, or --close closes it instead. The receipt does not mean the parent has read the message.',
      'This does not complete a managed dispatch. Workers still report worker_done. Retry with the same summary and --retry-request to recover the original send even if the parent has closed. A retry never selects a new parent.'
    ],
    examples: ['orca chat hand-back --summary-file result.md --close']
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
