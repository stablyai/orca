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
    path: ['speech', 'dictation-server', 'status'],
    summary: 'Show the OpenAI-compatible server this host transcribes voice dictation with',
    usage: 'orca speech dictation-server status [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    examples: ['orca speech dictation-server status --json']
  },
  {
    path: ['speech', 'dictation-server', 'set'],
    summary: 'Transcribe voice dictation on this host with an OpenAI-compatible server',
    usage:
      'orca speech dictation-server set --base-url <url> --model <model> [--key-stdin] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'base-url', 'model', 'key-stdin'],
    booleanFlags: ['key-stdin'],
    notes: [
      'For hosts with no Settings window, such as `orca serve`: the same as choosing OpenAI-compatible in Settings > Voice.',
      'The host calls <base-url>/audio/transcriptions and checks the server answers before saving.',
      'Dictation on this host is turned on and switches to this server, even if it does not answer yet; phones paired to it use it too.',
      'Refused when another Orca app on this computer saved a server this one cannot read.',
      'With --key-stdin the key is read from stdin so it never lands in shell history.',
      'Leaving out --key-stdin keeps a saved key while the base URL reaches the same server.'
    ],
    examples: [
      'orca speech dictation-server set --base-url http://studio:8000/v1 --model whisper-1',
      'printf %s "$GROQ_API_KEY" | orca speech dictation-server set --base-url https://api.groq.com/openai/v1 --model whisper-large-v3 --key-stdin',
      '$env:GROQ_API_KEY | orca speech dictation-server set --base-url https://api.groq.com/openai/v1 --model whisper-large-v3 --key-stdin'
    ]
  },
  {
    path: ['speech', 'dictation-server', 'clear'],
    summary: 'Stop using the OpenAI-compatible dictation server on this host and remove it',
    usage: 'orca speech dictation-server clear [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'The server is saved once per OS user (~/.orca), so this also removes it for other Orca apps on this computer.',
      'If dictation was using it, pick another model on the phone or in Settings.'
    ],
    examples: ['orca speech dictation-server clear']
  }
]
