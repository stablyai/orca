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
    path: ['chat', 'continues'],
    summary: 'List chats scheduled to continue automatically after a usage limit resets',
    rootHelp: { section: 'Chats' },
    usage: 'orca chat continues [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot'],
    notes: [
      'Lists open chats on this host that Orca will continue when their usage limit resets, soonest first.',
      'Chats past their reset time show `due now` while Orca finishes its reset grace and usage check (up to about two minutes).',
      'Use --bot <name> to show only one bot’s chats.'
    ],
    examples: ['orca chat continues', 'orca chat continues --bot alpha --json']
  },
  {
    path: ['chat', 'continues', 'cancel'],
    summary:
      'Cancel scheduled usage-limit auto-continues for one or more chats, a bot, or all chats',
    rootHelp: { section: 'Chats' },
    usage: 'orca chat continues cancel (<chat-id>... | --bot <name> | --all) [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'bot', 'all'],
    positionalArgs: ['id'],
    variadicPositional: true,
    repeatableFlags: ['id'],
    booleanFlags: ['all'],
    destructive: true,
    notes: [
      'Choose exactly one target: one or more chat IDs (from `orca chat continues` or `orca bot chats`), --bot <name> for all of that bot’s scheduled continues, or --all for every scheduled continue on this host.',
      'Cancelling keeps the chat and its history, does not change the global auto-continue setting, and still allows continuing by hand.',
      'Prints each chat’s result (`cancelled` or `not_scheduled`) and exits 1 if any chat was not cancelled.'
    ],
    examples: [
      'orca chat continues cancel orca_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595',
      'orca chat continues cancel --bot alpha',
      'orca chat continues cancel --all --json'
    ]
  }
]
