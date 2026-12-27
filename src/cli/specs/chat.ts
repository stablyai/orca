import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

const SESSION_HELP =
  '--session takes the chat session id `orca agent launch` prints, the `orca_session_id:` ID `orca agent list` prints, or a copied chat tab ID. Inside a local chat this defaults to that chat. To select a chat with --environment, pass --session.'

export const CHAT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['chat', 'continue-in-terminal'],
    summary: 'Fork an open chat into a new terminal',
    rootHelp: { section: 'Chats' },
    usage: 'orca chat continue-in-terminal [--session <id> | --recover <requestId>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'session', 'recover'],
    notes: [
      SESSION_HELP,
      'After a lost reply, use --recover without --session on the same host and pairing. This only reads the original answer. The host can forget it on restart, after 20 minutes or under load.',
      'Uses Continue in terminal on the chat’s host. The original stays open. The agent must support forking a saved conversation.',
      'Use result.handle for terminal commands. The host returns providerSessionId only when it can confirm the copy. Otherwise it is null. Running without --recover creates another copy.'
    ],
    examples: [
      'orca chat continue-in-terminal',
      'orca chat continue-in-terminal --session <sessionId> --json',
      'orca chat continue-in-terminal --recover <requestId> --json'
    ]
  },
  {
    path: ['chat', 'rename'],
    summary: 'Rename a chat tab',
    rootHelp: { section: 'Chats' },
    usage: 'orca chat rename [--session <id>] --name <text> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'session', 'name'],
    notes: [
      SESSION_HELP,
      'The name shows in the tab, the sidebar, Session History and on paired phones, the same as renaming the tab by hand.'
    ],
    examples: [
      'orca chat rename --name "Migrate auth to OAuth"',
      'orca chat rename --session <sessionId> --name "Release notes" --json'
    ]
  }
]
