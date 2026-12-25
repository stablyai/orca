import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_MEMORY_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'memory', 'list'],
    summary: 'List the facts Orca parses from a bot’s MEMORY.md',
    usage: 'orca bot memory list [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot'],
    notes: [
      'Run from a bot’s chat to read that bot’s memory, or select a bot by name or id with --bot.',
      'Reads the current file without changing it or its memory history. JSON facts contain a zero-based line index, date, text and source; plain output labels one-based file lines.',
      'A missing or unreadable MEMORY.md is an error, not an empty fact list.'
    ]
  },
  {
    path: ['bot', 'memory', 'forget'],
    hidden: true,
    summary: 'Take a fact out of MEMORY.md',
    usage: 'orca bot memory forget --fact <text> [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'fact', 'bot'],
    notes: [
      'Pass the fact’s words, or its whole line. Every line stating it goes.',
      'Use it to remove or replace a line: one taken out of MEMORY.md any other way is put back when the turn ends.'
    ]
  }
]
