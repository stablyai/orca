import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const SPEECH_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['speech', 'openai-key', 'status'],
    summary: 'Show whether this host has an OpenAI key for cloud voice dictation',
    usage: 'orca speech openai-key status [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    examples: ['orca speech openai-key status --json']
  },
  {
    path: ['speech', 'openai-key', 'set'],
    summary: 'Save the OpenAI key cloud voice dictation uses on this host, read from stdin',
    usage: 'orca speech openai-key set [--json] < key-file',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Reads the key from stdin so it never lands in shell history or a process list.',
      'The host that runs dictation seals it, so a headless `orca serve` host can use it.'
    ],
    examples: [
      'printf %s "$OPENAI_API_KEY" | orca speech openai-key set',
      '$env:OPENAI_API_KEY | orca speech openai-key set'
    ]
  },
  {
    path: ['speech', 'openai-key', 'clear'],
    summary: 'Remove the OpenAI key cloud voice dictation uses on this host',
    usage: 'orca speech openai-key clear [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    examples: ['orca speech openai-key clear']
  },
  {
    path: ['speech', 'deepgram-key', 'status'],
    summary: 'Show whether this host has a Deepgram key for cloud voice dictation',
    usage: 'orca speech deepgram-key status [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    examples: ['orca speech deepgram-key status --json']
  },
  {
    path: ['speech', 'deepgram-key', 'set'],
    summary: 'Save the Deepgram key cloud voice dictation uses on this host, read from stdin',
    usage: 'orca speech deepgram-key set [--json] < key-file',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Reads the key from stdin so it never lands in shell history or a process list.',
      'The host that runs dictation seals it, so a headless `orca serve` host can use it.'
    ],
    examples: [
      'printf %s "$DEEPGRAM_API_KEY" | orca speech deepgram-key set',
      '$env:DEEPGRAM_API_KEY | orca speech deepgram-key set'
    ]
  },
  {
    path: ['speech', 'deepgram-key', 'clear'],
    summary: 'Remove the Deepgram key cloud voice dictation uses on this host',
    usage: 'orca speech deepgram-key clear [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    examples: ['orca speech deepgram-key clear']
  }
]
