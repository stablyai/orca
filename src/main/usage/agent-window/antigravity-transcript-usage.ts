// Antigravity writes each model step's tokens to its conversation transcript: `input_tokens`
// (uncached), `cache_read_tokens` and `output_tokens`. It has no cache-write meter.

import { createReadStream } from 'node:fs'
import { isSafeAntigravityConversationId } from '../../antigravity/transcripts/antigravity-brain-paths'
import { findAntigravityTranscriptSource } from '../../antigravity/transcripts/antigravity-transcript-source-discovery'
import { MAX_RAW_TRANSCRIPT_BYTES } from '../../antigravity/transcripts/antigravity-transcript-turns'
import { MAX_LEGACY_IMPORT_RECORD_BYTES } from '../../native-chat/agent-session-journal/history-import/journal-legacy-transcript-stream'
import { splitTranscriptStreamLines } from '../../native-chat/transcript-streaming/transcript-stream-lines'
import type { StructuredAgentSessionGoneRun } from '../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'

export type AntigravityWindowUsage = {
  steps: number
  inputTokens: number
  cacheReadTokens: number
  outputTokens: number
  model: string | null
}

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0

/** Sums the model steps created from `from` through `to`; agy stamps steps to the second. */
export async function sumAntigravityTranscriptUsage(
  lines: AsyncIterable<string>,
  from: number,
  to: number,
  takeFirstSecond = true
): Promise<AntigravityWindowUsage> {
  const sum: AntigravityWindowUsage = {
    steps: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    model: null
  }
  for await (const line of lines) {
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
    // Second precision: a run's step stamped in its first second still belongs to it.
    const start = takeFirstSecond ? Math.floor(from / 1000) * 1000 : from
    if (!Number.isFinite(at) || at < start || at > to) {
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

/** Reads chunk by chunk, so a long transcript never blocks the runtime's loop or loads whole.
 *  Rejects past the limits Orca's own agy transcript reader has, rather than sum a part. */
async function* transcriptLines(
  files: readonly string[],
  signal: AbortSignal
): AsyncGenerator<string> {
  let bytes = 0
  for (const path of files) {
    const stream = createReadStream(path, { signal })
    for await (const { line, byteLength } of splitTranscriptStreamLines(
      stream,
      MAX_LEGACY_IMPORT_RECORD_BYTES
    )) {
      bytes += byteLength
      if (bytes > MAX_RAW_TRANSCRIPT_BYTES) {
        throw new Error('Antigravity transcript is too large to read')
      }
      yield line
    }
  }
}

const TRANSCRIPT_READ_TIMEOUT_MS = 30_000

/** Null when no transcript for the conversation exists; rejects when one could not be read. Looks
 *  where the chat's agy wrote it: the chat's own session slot under Orca's data, then its account
 *  home, as Orca's chat view does. */
export async function readAntigravityWindowUsage(
  chat: StructuredAgentSessionGoneRun['record'],
  conversationId: string,
  from: number,
  to: number,
  takeFirstSecond = true
): Promise<AntigravityWindowUsage | null> {
  if (!isSafeAntigravityConversationId(conversationId)) {
    return null
  }
  const found = await findAntigravityTranscriptSource(
    chat,
    conversationId,
    AbortSignal.timeout(TRANSCRIPT_READ_TIMEOUT_MS),
    { rejectOnIoError: true }
  )
  if (found.kind === 'missing') {
    return null
  }
  if (found.kind !== 'found') {
    throw new Error('Antigravity transcript is too large to read')
  }
  // One source per conversation: a full transcript repeats the compact one's steps.
  // Bounded too: a stalled read would hold the single-flight usage pass until restart.
  const signal = AbortSignal.timeout(TRANSCRIPT_READ_TIMEOUT_MS)
  return sumAntigravityTranscriptUsage(
    transcriptLines(found.source.files, signal),
    from, to, takeFirstSecond
  )
}
