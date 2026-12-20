import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const CHAT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['chat', 'rename'],
    summary: 'Rename a chat tab',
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
    path: ['chat', 'notice'],
    summary: 'Add a display-only Markdown notice to a chat without starting a model turn',
    usage:
      'orca chat notice [--session <orca_session_id>] (--text <markdown> | --text-file <path|->) [--id <key>] [--label <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'session', 'text', 'text-file', 'id', 'label'],
    notes: [
      '--session takes the chat session id. Run inside a chat, it defaults to that chat; with --environment it is required.',
      'Adds a visible Markdown notice bubble to the chat UI without adding it to the model prompt history, running hooks, or starting a turn.',
      'Pass --id <key> for idempotent retries: repeating the same key and text dedupes cleanly.'
    ],
    examples: [
      'orca chat notice --session <orca_session_id> --text "Task X merged" --id task-x-merged',
      'orca chat notice --text "Reviewer started" --json'
    ]
  },
  {
    path: ['chat', 'origin'],
    summary: 'Inspect and verify the host-signed origin of the active turn in a chat',
    usage: 'orca chat origin [--session <orca_session_id>] [--verify] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'session', 'verify'],
    booleanFlags: ['verify'],
    notes: [
      'Returns the host-signed Ed25519 turn-origin attestation (human, bot, automation, webhook, or connector) and sender identity.',
      '--verify exits non-zero if no active turn origin is present or if the Ed25519 signature does not match the host public key.'
    ],
    examples: [
      'orca chat origin --session <orca_session_id> --verify --json',
      'orca chat origin --verify'
    ]
  }
]
