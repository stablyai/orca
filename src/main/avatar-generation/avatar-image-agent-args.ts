import { join } from 'node:path'
import type { AvatarImageAgent } from '../../shared/avatar-generation/avatar-generation-contract'

export const PROMPT_FILE = 'prompt.txt'

// agy makes images only through its built-in image-generator subagent, which saves under its own home.
const ANTIGRAVITY_IMAGE_STEER =
  'Use the image-generator subagent for this and wait for it to finish. Do not copy, move or save the image yourself.'

export function agentArgs(agent: AvatarImageAgent, cwd: string, prompt: string): string[] {
  if (agent === 'codex') {
    // Read-only: the image tool saves under CODEX_HOME by itself; the run needs no shell or writes.
    // Low effort makes the same picture about a fifth faster than a high default.
    return [
      'exec',
      '--json',
      '--skip-git-repo-check',
      '--ephemeral',
      '-s',
      'read-only',
      '-c',
      'model_reasoning_effort="low"',
      '-C',
      cwd,
      '-'
    ]
  }
  if (agent === 'antigravity') {
    // Headless agy denies every tool that would ask for approval, so it can't run commands or write files.
    return [
      '-p',
      `${ANTIGRAVITY_IMAGE_STEER} ${prompt}`,
      '--output-format',
      'stream-json',
      '--print-timeout',
      '230s'
    ]
  }
  // The image tool is the only tool and the only one allowed; dontAsk refuses anything else,
  // and with Grok's default config it refuses the image tool too unless allowed by name.
  return [
    '--prompt-file',
    join(cwd, PROMPT_FILE),
    '--permission-mode',
    'dontAsk',
    '--tools',
    'image_gen',
    '--allow',
    'image_gen',
    '--disable-web-search',
    // Low effort makes the same picture about a fifth faster.
    '--reasoning-effort',
    'low',
    '--output-format',
    'streaming-json',
    '--cwd',
    cwd
  ]
}
