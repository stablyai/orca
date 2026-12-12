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
    path: ['chat', 'move'],
    summary: 'Move a closed chat to another project',
    usage: 'orca chat move --session <id> --worktree <selector> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'session', 'worktree'],
    notes: [
      '--session takes the chat session id (Copy Session ID in Session History, or what `orca agent launch` printed).',
      'The chat must be closed. It then shows under the new project in the sidebar and Session History, and runs there when reopened. Earlier parts of the chat (before /clear) move with it.',
      'The target must be a project on the same host as the chat.'
    ],
    examples: [
      'orca chat move --session <sessionId> --worktree path:/Users/me/code/app',
      'orca chat move --session <sessionId> --worktree id:<workspaceId> --json'
    ]
  }
]
