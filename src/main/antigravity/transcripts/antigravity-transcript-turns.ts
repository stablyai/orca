// Streams agy's transcript files into digest-backed turns with post-read stability validation.

import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { extractString } from '#shared/text/trimmed-string'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { legacyItemBody } from '../../native-chat/agent-session-journal/history-import/journal-replacement-items'
import { MAX_LEGACY_IMPORT_RECORD_BYTES } from '../../native-chat/agent-session-journal/history-import/journal-legacy-transcript-stream'
import { LEGACY_IMPORT_BLOCK_LIMITS } from '../../native-chat/agent-session-journal/history-import/journal-transcript-import-limits'
import { HISTORY_CATCH_UP_MAX_IMPORT_BYTES } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batches'
import * as antigravityDecoder from '../../native-chat/transcript-decoding/transcript-line-decoders-antigravity'
import { splitTranscriptStreamLines } from '../../native-chat/transcript-streaming/transcript-stream-lines'
import {
  formatAntigravityFileStamp,
  revalidateAntigravitySourceStamp,
  type AntigravityTranscriptSource
} from './antigravity-transcript-source-discovery'
import {
  digestAntigravityText,
  extractAntigravityBoundedMessageText,
  extractAntigravityMessageText,
  normalizeAntigravityText
} from './antigravity-transcript-prompt-digests'
import type {
  AntigravityTranscriptTurn,
  DecodedAntigravityStep
} from './antigravity-transcript-turn-matching'
import * as turnCheckpoint from './antigravity-transcript-turn-checkpoint'
import * as turnOverlay from './antigravity-transcript-turn-overlay'

const LINES_PER_YIELD = 256
const MAX_RAW_TRANSCRIPT_BYTES = 64 * 1024 * 1024
const MAX_RAW_TRANSCRIPT_LINES = 100_000
const OVERSIZED_SENTINEL = '__ORCA_OVERSIZED_LINE__'

type ReadAntigravityTranscriptResult =
  | { ok: true; turns: AntigravityTranscriptTurn[] }
  | { ok: false; reason: 'malformed' | 'oversized' | 'too-large' | 'file-changed' }

type ReadFailure = Extract<ReadAntigravityTranscriptResult, { ok: false }>
type ReadInput = {
  source: AntigravityTranscriptSource
  signal: AbortSignal
  check: () => void
  yieldTurn: () => Promise<void>
}

function isDamagedConversationRecord(record: Record<string, unknown>): boolean {
  const source = extractString(record.source)
  const type = extractString(record.type)
  const isUserRecord =
    (source === 'USER_EXPLICIT' || source === 'USER') &&
    (type === 'USER_INPUT' || type === 'REQUEST')
  const isPlannerResponse = source === 'MODEL' && type === 'PLANNER_RESPONSE'
  if (!isUserRecord && !isPlannerResponse) {
    return false
  }
  const step = typeof record.step_index === 'number' ? String(record.step_index) : record.step_index
  if (typeof step !== 'string' || !/^\d+$/.test(step)) {
    return true
  }
  // Tool-only and thinking-only PLANNER_RESPONSE steps omit `content`.
  if (isPlannerResponse && record.content === undefined) {
    return false
  }
  return typeof record.content !== 'string'
}

async function streamHandle(
  guard: turnCheckpoint.TranscriptHandleGuard,
  start: number,
  overlay: turnOverlay.TranscriptReadOverlay,
  yieldTurn: () => Promise<void>,
  checkAbort: () => void
): Promise<
  { ok: true; offset: number; endsWithNewline: boolean } | { ok: false; failure: ReadFailure }
> {
  let offset = start
  let endsWithNewline = true
  for await (const { line, byteLength, terminated } of splitTranscriptStreamLines(
    guard.chunks(start, checkAbort),
    MAX_LEGACY_IMPORT_RECORD_BYTES,
    () => OVERSIZED_SENTINEL
  )) {
    checkAbort()
    // The splitter ends with an empty record after a final newline; counting it would drift on every resume.
    if (byteLength === 0) {
      continue
    }
    overlay.rawBytes += byteLength
    overlay.rawLines++
    if (
      overlay.rawBytes > MAX_RAW_TRANSCRIPT_BYTES ||
      overlay.rawLines > MAX_RAW_TRANSCRIPT_LINES
    ) {
      return { ok: false, failure: { ok: false, reason: 'too-large' } }
    }
    if (line === OVERSIZED_SENTINEL) {
      return { ok: false, failure: { ok: false, reason: 'oversized' } }
    }
    const failure = applyTranscriptLine(overlay, line.endsWith('\r') ? line.slice(0, -1) : line)
    if (failure) {
      return { ok: false, failure }
    }
    offset += byteLength
    endsWithNewline = terminated
    if (overlay.rawLines % LINES_PER_YIELD === 0) {
      await yieldTurn()
    }
  }
  return { ok: true, offset, endsWithNewline }
}

export async function readAntigravityTranscriptTurns(
  input: ReadInput
): Promise<ReadAntigravityTranscriptResult> {
  const checkAbort = () => {
    input.signal.throwIfAborted()
    input.check()
  }
  const { files, chunkDir } = input.source
  // Only a monolithic transcript grows by appends alone; chunk directories always reread from byte 0.
  if (chunkDir === undefined && files.length === 1) {
    return readMonolithicTranscript(input, files[0]!, checkAbort)
  }
  const overlay = turnOverlay.createTranscriptOverlay()
  for (const filePath of files) {
    checkAbort()
    const guard = await turnCheckpoint.openTranscriptHandle(filePath, input.signal)
    if (!guard) {
      return { ok: false, reason: 'file-changed' }
    }
    try {
      const streamed = await streamHandle(guard, 0, overlay, input.yieldTurn, checkAbort)
      if (!streamed.ok) {
        return streamed.failure
      }
    } finally {
      await guard.close()
    }
  }
  const afterStamp = await revalidateAntigravitySourceStamp(input.source, input.signal)
  return afterStamp === input.source.stamp
    ? { ok: true, turns: turnOverlay.materializeTranscriptTurns(overlay) }
    : { ok: false, reason: 'file-changed' }
}

async function readMonolithicTranscript(
  input: ReadInput,
  filePath: string,
  checkAbort: () => void
): Promise<ReadAntigravityTranscriptResult> {
  checkAbort()
  let restorable = turnCheckpoint.takeTranscriptCheckpoint(filePath)
  let guard: turnCheckpoint.TranscriptHandleGuard | null = null
  try {
    guard = await turnCheckpoint.openTranscriptHandle(filePath, input.signal)
    if (!guard) {
      restorable = undefined
      return { ok: false, reason: 'file-changed' }
    }
    checkAbort()
    const info = await guard.stat()
    checkAbort()
    if (!info.isFile() || formatAntigravityFileStamp(info) !== input.source.stamp) {
      return { ok: false, reason: 'file-changed' }
    }
    const current = restorable
      ? await turnCheckpoint.isCheckpointCurrentOnHandle(
          guard,
          info,
          restorable,
          input.source.stamp
        )
      : false
    if (!current) {
      restorable = undefined
    }
    const validated = restorable
    let checkpoint = restorable
    checkAbort()
    while (true) {
      const overlay = turnOverlay.createTranscriptOverlay(checkpoint?.state)
      let streamed: Awaited<ReturnType<typeof streamHandle>>
      try {
        streamed = await streamHandle(
          guard,
          checkpoint?.offset ?? 0,
          overlay,
          input.yieldTurn,
          checkAbort
        )
      } catch (error) {
        if (!checkpoint || input.signal.aborted) {
          throw error
        }
        // Let caller check() errors propagate; otherwise fall back from the resumed offset to byte 0.
        input.check()
        restorable = checkpoint = undefined
        continue
      }
      if (!streamed.ok) {
        if (!checkpoint) {
          // Keep the validated newline-aligned checkpoint if the byte-0 retry also failed on a partial tail.
          restorable = validated
          return streamed.failure
        }
        // Misplaced resume offset or unexpected failure: discard checkpoint and retry from byte 0.
        restorable = checkpoint = undefined
        continue
      }
      // Read anchors from the same handle before revalidating so they describe the exact bytes parsed.
      const anchors =
        streamed.endsWithNewline && streamed.offset > 0
          ? await turnCheckpoint.readCheckpointAnchorsOnHandle(
              guard,
              info,
              streamed.offset,
              checkpoint
            )
          : null
      const [afterStamp, afterInfo] = await Promise.all([
        revalidateAntigravitySourceStamp(input.source, input.signal),
        guard.stat().catch((err) => (input.signal.aborted ? Promise.reject(err) : null))
      ])
      if (
        afterStamp !== input.source.stamp ||
        !afterInfo ||
        formatAntigravityFileStamp(afterInfo) !== input.source.stamp
      ) {
        return { ok: false, reason: 'file-changed' }
      }
      const turns = turnOverlay.materializeTranscriptTurns(overlay)
      restorable = undefined
      if (anchors) {
        turnCheckpoint.storeTranscriptCheckpoint(filePath, {
          state: turnOverlay.commitTranscriptOverlay(overlay),
          offset: streamed.offset,
          stamp: afterStamp,
          ...anchors
        })
      } else if (checkpoint) {
        // Unterminated trailing line: keep the prior newline-aligned checkpoint untouched.
        turnCheckpoint.restoreTranscriptCheckpoint(filePath, checkpoint)
      }
      return { ok: true, turns }
    }
  } finally {
    if (restorable) {
      turnCheckpoint.restoreTranscriptCheckpoint(filePath, restorable)
    }
    await guard?.close()
  }
}

function savedOversizedPromptText(
  savedText: string,
  message: NativeChatMessage
): string | undefined {
  const saved = antigravityDecoder.oversizedSavedAntigravityUserMessage(
    savedText,
    message,
    LEGACY_IMPORT_BLOCK_LIMITS.inlineHeadBytes
  )
  return saved
    ? extractAntigravityMessageText(legacyItemBody(saved, LEGACY_IMPORT_BLOCK_LIMITS)).text
    : undefined
}

function applyTranscriptLine(
  overlay: turnOverlay.TranscriptReadOverlay,
  line: string
): ReadFailure | null {
  if (line.length === 0) {
    return null
  }
  const parsedRecord = parseJsonObject(line)
  if (!parsedRecord || isDamagedConversationRecord(parsedRecord)) {
    return { ok: false, reason: 'malformed' }
  }
  const previous = overlay.limitedStep
  overlay.limitedStep = undefined
  if (previous && antigravityDecoder.antigravityDiscardsStep(parsedRecord, previous.index)) {
    turnOverlay.recordTranscriptStep(overlay, { ...previous.step, discarded: true })
    return null
  }
  if (antigravityDecoder.isAntigravitySystemMessageRecord(parsedRecord)) {
    turnOverlay.recordTranscriptSystemMessage(overlay)
    return null
  }
  const decoded = antigravityDecoder.decodeAntigravityTranscriptRecord(parsedRecord)
  if (!decoded || (decoded.message.role !== 'user' && decoded.message.role !== 'assistant')) {
    return null
  }
  const rawText = antigravityDecoder.rawAntigravityTranscriptText(parsedRecord, decoded.message)
  const fullText = normalizeAntigravityText(rawText)
  const body = legacyItemBody(decoded.message, LEGACY_IMPORT_BLOCK_LIMITS)
  const rawBoundedText = savedOversizedPromptText(rawText, decoded.message)
  const serializedBody = JSON.stringify(body)
  const altFullText =
    decoded.message.role === 'user'
      ? antigravityDecoder.extractFirstCloserAntigravityUserRequest(parsedRecord.content)
      : undefined
  const firstBlock = decoded.message.blocks[0]
  const contextStripped =
    decoded.message.role === 'user' && firstBlock?.type === 'text' && firstBlock.text !== rawText
  const trimmedBoundedText = contextStripped
    ? savedOversizedPromptText(firstBlock.text.trimStart(), decoded.message)
    : undefined
  const step: DecodedAntigravityStep = {
    recordId: decoded.recordId,
    role: decoded.message.role,
    body,
    bodyDigest: digestAntigravityText(serializedBody),
    fullText,
    boundedText: extractAntigravityBoundedMessageText(body, LEGACY_IMPORT_BLOCK_LIMITS),
    ...(rawBoundedText !== undefined ? { rawBoundedText } : {}),
    ...(trimmedBoundedText !== undefined ? { trimmedBoundedText } : {}),
    ...(contextStripped ? { contextStripped: true as const } : {}),
    ...(altFullText !== undefined ? { altFullText } : {}),
    ...(decoded.message.timestamp != null ? { observedAt: decoded.message.timestamp } : {})
  }
  const serializedBytes = Buffer.byteLength(serializedBody, 'utf8')
  overlay.retainedBytes += serializedBytes + 128
  if (overlay.retainedBytes > HISTORY_CATCH_UP_MAX_IMPORT_BYTES) {
    return { ok: false, reason: 'too-large' }
  }
  // Account for V8 sliced-string retention of `line`, plus copied text fields and long recordIds.
  const textLen =
    line.length +
    fullText.length +
    (rawBoundedText?.length ?? 0) +
    (trimmedBoundedText?.length ?? 0) +
    (altFullText?.length ?? 0)
  overlay.heapBytes += serializedBytes + 2 * (textLen + step.recordId.length) + 256
  turnOverlay.recordTranscriptStep(overlay, step)
  const index = antigravityDecoder.antigravityLimitedStep(parsedRecord)
  if (index !== undefined) {
    overlay.limitedStep = { index, step }
  }
  return null
}
