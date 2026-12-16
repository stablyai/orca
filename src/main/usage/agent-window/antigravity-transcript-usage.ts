// Antigravity writes each model step's tokens to its conversation transcript: `input_tokens`
// (uncached), `cache_read_tokens` and `output_tokens`. It has no cache-write meter.

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { ANTIGRAVITY_ACP_HOME } from '../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import {
  antigravityTranscriptPath,
  isSafeAntigravityConversationId
} from '../../antigravity/antigravity-brain-paths'
import { antigravityChatBrainDir } from '../../antigravity/antigravity-chat-home'

export type AntigravityWindowUsage = {
  steps: number
  inputTokens: number
  cacheReadTokens: number
  outputTokens: number
  model: string | null
}

/** Where agy keeps conversations: Orca's managed chat home, then the CLI's own. */
export function antigravityBrainDirs(stateDirectory: string, home = homedir()): string[] {
  return [
    antigravityChatBrainDir(stateDirectory),
    join(home, '.gemini', 'antigravity-cli', 'brain'),
    join(home, '.gemini', ANTIGRAVITY_ACP_HOME, 'brain')
  ]
}

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0

/** Sums the model steps created from `from` through `to`; agy stamps steps to the second. */
export function sumAntigravityTranscriptUsage(
  transcript: string,
  from: number,
  to: number
): AntigravityWindowUsage {
  const sum: AntigravityWindowUsage = {
    steps: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    model: null
  }
  for (const line of transcript.split('\n')) {
    if (!line.trim()) {
      continue
    }
    let step: unknown
    try {
      step = JSON.parse(line)
    } catch {
      continue
    }
    if (typeof step !== 'object' || step === null || !('input_tokens' in step)) {
      continue
    }
    const at = 'created_at' in step ? Date.parse(String(step.created_at)) : Number.NaN
    // Second precision: a step stamped in the window's first second still belongs to it.
    if (!Number.isFinite(at) || at < Math.floor(from / 1000) * 1000 || at > to) {
      continue
    }
    sum.steps += 1
    sum.inputTokens += count(step.input_tokens)
    sum.cacheReadTokens += 'cache_read_tokens' in step ? count(step.cache_read_tokens) : 0
    sum.outputTokens += 'output_tokens' in step ? count(step.output_tokens) : 0
    if ('model' in step && typeof step.model === 'string') {
      sum.model = step.model
    }
  }
  return sum
}

/** Null when no transcript for the conversation is found. */
export async function readAntigravityWindowUsage(
  conversationId: string,
  brainDirs: readonly string[],
  from: number,
  to: number
): Promise<AntigravityWindowUsage | null> {
  if (!isSafeAntigravityConversationId(conversationId)) {
    return null
  }
  for (const dir of brainDirs) {
    const compact = antigravityTranscriptPath(dir, conversationId)
    // One file per conversation: the full transcript repeats the compact one's steps.
    for (const path of [compact, join(dirname(compact), 'transcript_full.jsonl')]) {
      const transcript = await readFile(path, 'utf8').catch(() => null)
      if (transcript !== null) {
        return sumAntigravityTranscriptUsage(transcript, from, to)
      }
    }
  }
  return null
}
