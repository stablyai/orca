import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_MEMORY_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'memory', 'provider'],
    summary: 'Connect a private Home Chat to a memory plugin or disconnect it',
    usage: 'orca bot memory provider --bot <name> --plugin <publisher.id|off> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'plugin'],
    notes: [
      'Only the owner can select a provider. The approved worker receives private Home Chat text typed on the host desktop and may store or forward it.',
      'Use --plugin off to disconnect. This keeps existing data and leaves native memory unchanged.'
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
