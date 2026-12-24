import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const CHAT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['chat', 'export'],
    summary: 'Export the retained chat transcript to Markdown',
    rootHelp: { section: 'Chats' },
    usage: 'orca chat export --chat <id> --out <file> [--format markdown] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'chat', 'out', 'format'],
    notes: [
      '--chat takes an Orca session ID from agent list or Copy Orca Session ID; --environment selects a paired host. The output file is always on the computer running this command.',
      'Exports all retained user and assistant text in journal order, with title, bot, dates and tool names. Text is archived literally in fenced Markdown blocks; reasoning, system prompts, tool inputs/outputs and attachment bytes are omitted. Images have placeholders.',
      'The session ID follows its current /clear successor. Deleted history is not recovered. If the chat changes or any required item remains shortened, export fails without publishing a partial file.',
      'The destination must not exist, and its filesystem must support hard links. Files are private to the current user on platforms supporting Unix file modes.'
    ],
    examples: [
      'orca chat export --chat <id> --out conversation.md',
      'orca chat export --chat <id> --out conversation.md --environment <host> --json'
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
