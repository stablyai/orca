import type { NativeChatMessage } from '../../shared/native-chat/native-chat-types'
import type { ReadTranscriptResult } from '../native-chat/transcript-reader'

export type CodaTranscriptFullResult = ReadTranscriptResult

export type CodaTranscriptTailResult = {
  messages: NativeChatMessage[]
  hasMore: boolean
  beforeOffset: number
  notFound?: true
  error?: string
}

export type CodaTitleUpdateResult = { changes: number }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Narrow the structured-clone of a full transcript read; null when malformed. */
export function parseCodaTranscriptFullResult(value: unknown): CodaTranscriptFullResult | null {
  if (!isRecord(value)) {
    return null
  }
  const messages = value.messages
  if (messages !== undefined && !Array.isArray(messages)) {
    return null
  }
  if (value.error !== undefined && typeof value.error !== 'string') {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: structured clone of the worker's own ReadTranscriptResult; shape checked above
  return value as CodaTranscriptFullResult
}

/** Narrow the structured-clone of a tail transcript read; null when malformed. */
export function parseCodaTranscriptTailResult(value: unknown): CodaTranscriptTailResult | null {
  if (!isRecord(value)) {
    return null
  }
  if (!Array.isArray(value.messages)) {
    return null
  }
  if (typeof value.hasMore !== 'boolean' || typeof value.beforeOffset !== 'number') {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: structured clone of the worker's own tail result; messages/hasMore/beforeOffset checked above
  return value as CodaTranscriptTailResult
}

/** Narrow the structured-clone of a title update; null when malformed. */
export function parseCodaTitleUpdateResult(value: unknown): CodaTitleUpdateResult | null {
  if (!isRecord(value) || typeof value.changes !== 'number') {
    return null
  }
  return { changes: value.changes }
}

/** A failed worker read answers an error result, never a fake success. */
export function codaTranscriptFullFailure(): CodaTranscriptFullResult {
  return { error: 'Transcript unavailable' }
}

export function codaTranscriptTailFailure(): CodaTranscriptTailResult {
  return { messages: [], hasMore: false, beforeOffset: 0, error: 'Transcript unavailable' }
}

export function codaTitleUpdateFailure(): CodaTitleUpdateResult {
  return { changes: 0 }
}
