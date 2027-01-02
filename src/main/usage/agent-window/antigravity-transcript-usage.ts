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
  /** The newest model step counted (agy numbers each conversation's steps); null when none was. */
  lastStep: number | null
  /** With no cursor, a step stamped in the window's first second but before `from` was left out:
   *  it may belong to this window or the one before, so the sum is not known. */
  firstSecondSkipped?: true
}

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0

/** Sums the model steps created from `from` through `to`; agy stamps steps to the second. */
export async function sumAntigravityTranscriptUsage(
  lines: AsyncIterable<string>,
  from: number,
  to: number,
  takeFirstSecond = true,
  /** Steps up to this one were counted already; the window then takes its first second. */
  afterStep: number | null = null
): Promise<AntigravityWindowUsage> {
  const sum: AntigravityWindowUsage = {
    steps: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    model: null,
    lastStep: null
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
    const start = takeFirstSecond || afterStep !== null ? Math.floor(from / 1000) * 1000 : from
    const index =
      'step_index' in step && typeof step.step_index === 'number' ? step.step_index : null
    if (afterStep === null && at >= Math.floor(from / 1000) * 1000 && at < start && at <= to) {
      sum.firstSecondSkipped = true
    }
    if (
      !Number.isFinite(at) ||
      at < start ||
      at > to ||
      (afterStep !== null && index !== null && index <= afterStep)
    ) {
      continue
    }
    sum.steps += 1
    sum.lastStep = index === null ? sum.lastStep : Math.max(sum.lastStep ?? index, index)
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
  takeFirstSecond = true,
  afterStep: number | null = null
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
    from,
    to,
    takeFirstSecond,
    afterStep
  )
}

// The newest step each conversation's last bot turn counted. A chat's turns are back to back and agy
// stamps steps to the second, so the next turn counts from its first second but after this step.
const MAX_CONVERSATIONS = 1_024
const lastTurnSteps = new Map<string, number>()
// Each conversation's turn read in flight, so the next waits for its cursor.
const turnReads = new Map<string, Promise<void>>()

/** One chat turn's steps; each step counts for one turn. Without a remembered step (Orca restarted)
 *  a step in the turn's first second may be either turn's, so the turn is then unknown. */
export function readAntigravityTurnUsage(
  chat: StructuredAgentSessionGoneRun['record'],
  conversationId: string,
  from: number,
  to: number
): Promise<AntigravityWindowUsage | null> {
  // One read per conversation at a time: the next turn starts from this one's cursor.
  const read = (turnReads.get(conversationId) ?? Promise.resolve()).then(() =>
    readTurnAfterCursor(chat, conversationId, from, to)
  )
  const settled = read.then(
    () => undefined,
    () => undefined
  )
  turnReads.set(conversationId, settled)
  void settled.then(() => {
    if (turnReads.get(conversationId) === settled) {
      turnReads.delete(conversationId)
    }
  })
  return read
}

async function readTurnAfterCursor(
  chat: StructuredAgentSessionGoneRun['record'],
  conversationId: string,
  from: number,
  to: number
): Promise<AntigravityWindowUsage | null> {
  const after = lastTurnSteps.get(conversationId) ?? null
  const sum = await readAntigravityWindowUsage(chat, conversationId, from, to, false, after)
  if (sum?.lastStep !== null && sum?.lastStep !== undefined) {
    lastTurnSteps.delete(conversationId)
    lastTurnSteps.set(conversationId, sum.lastStep)
    if (lastTurnSteps.size > MAX_CONVERSATIONS) {
      const oldest = lastTurnSteps.keys().next().value
      if (oldest !== undefined) {
        lastTurnSteps.delete(oldest)
      }
    }
  }
  return sum
}
