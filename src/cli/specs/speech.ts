import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'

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
    path: ['speech', 'vocabulary'],
    summary: 'Read filtered dictation vocabulary terms and spoken aliases for a workspace',
    usage: 'orca speech vocabulary [--worktree <selector>] [--limit <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'limit'],
    notes: [
      'Defaults to Orca’s active worktree when --worktree is omitted.',
      'Works even when Orca’s built-in voice dictation engine is disabled.',
      'Opt-in per repository: returns shared=false and no entries unless dictation vocabulary sharing is enabled in Project Settings.',
      'Vocabulary entries return only filtered workspace symbol terms, agent conversation identifiers, and personal dictionary terms with spoken aliases — never source code, file paths, or chat transcripts. Top-level snapshot metadata includes worktreeId (Orca’s standard worktree identifier, which embeds the worktree path) and repoId for scope matching.'
    ],
    examples: [
      'orca speech vocabulary --json',
      'orca speech vocabulary --worktree branch:main --limit 100 --json'
    ]
  }
]
