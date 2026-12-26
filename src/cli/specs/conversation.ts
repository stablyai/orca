import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const CONVERSATION_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['conversation', 'read'],
    summary: 'Read a referenced conversation from any supported agent',
    usage:
      'orca conversation read <reference-uri> [--from <message-index>] [--cursor <cursor>] [--limit <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'reference', 'from', 'cursor', 'limit'],
    positionalArgs: ['reference'],
    notes: [
      'Reads the original conversation without starting its agent. Continue with the returned nextCursor. A changed source requires a fresh read.'
    ]
  },
  {
    path: ['conversation', 'search'],
    summary: 'Find text inside one referenced conversation',
    usage:
      'orca conversation search <reference-uri> --query <words> [--cursor <cursor>] [--limit <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'reference', 'query', 'cursor', 'limit'],
    positionalArgs: ['reference'],
    notes: [
      'Literal case-insensitive search of this conversation only. Does not require the global search index.'
    ]
  }
]

export const CONVERSATION_FLAG_HELP = {
  'conversation read': {
    from: '--from <index>         Start at this messageIndex (zero-based, as returned by search)',
    reference: '--reference <uri>      Conversation link attached to a message',
    cursor: '--cursor <cursor>      Opaque nextCursor returned by the previous read',
    limit: '--limit <n>            Message slices per page (default 20, maximum 100)'
  },
  'conversation search': {
    reference: '--reference <uri>      Conversation link attached to a message',
    query: '--query <text>         Literal text to find inside this conversation',
    cursor: '--cursor <cursor>      Opaque nextCursor returned by the same search',
    limit: '--limit <n>            Matching message slices per page (default 20, maximum 100)'
  }
}
