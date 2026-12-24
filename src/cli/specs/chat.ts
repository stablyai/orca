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
    path: ['chat', 'set-group'],
    summary: 'Put a chat tab in a named tab group, or take it out',
    rootHelp: { section: 'Chats' },
    usage: 'orca chat set-group [--session <id>] [--group <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'session', 'group'],
    notes: [
      'A tab group is a named set of tabs in one pane, shown as a colored label before them in its tab strip. The chat joins the group with this name in its pane, which is made when the pane has none.',
      'Omit --group to take the chat out of its group.',
      '--session takes the chat session id `orca agent launch` prints. Run inside a chat, it defaults to that chat.'
    ],
    examples: [
      'orca chat set-group --session <sessionId> --group "Review run 7"',
      'orca chat set-group --session <sessionId> --json'
    ]
  }
]
