import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'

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
    path: ['chat', 'fork'],
    summary: 'Fork a chat into a new tab or split',
    rootHelp: { section: 'Chats' },
    usage:
      'orca chat fork [--session <id>] [--split right|down] [--name <text>] [--prompt <text>] [--focus] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'session', 'split', 'name', 'prompt', 'focus'],
    booleanFlags: ['focus'],
    notes: [
      '--session takes the chat session id `orca agent launch` prints, the `orca_session_id:` ID `orca agent list` prints, or a copied chat tab ID. Run inside a chat, it defaults to that chat; with --environment it is required.',
      'Forks from the latest finished response so an agent can run it during its own reply.',
      'Use --split right or --split down to place the fork beside or below the source chat. Without --split, it opens in a new tab.'
    ],
    examples: [
      'orca chat fork --split down',
      'orca chat fork --session <sessionId> --split right --name "Explore alt" --focus --json'
    ]
  }
]
