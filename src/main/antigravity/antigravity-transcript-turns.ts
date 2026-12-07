// Streams agy's transcript files into digest-backed turns using bounded incremental byte-offset checkpoints.

import type { Stats } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { extractString } from '../../shared/text/trimmed-string'
import { parseJsonObject } from '../ai-vault/parsing/session-json-object'
import { isENOENT } from '../filesystem/local-file-io/filesystem-path-containment'
import { MAX_LEGACY_IMPORT_RECORD_BYTES } from '../native-chat/agent-session-journal/history-import/journal-legacy-transcript-stream'
import { legacyItemBody } from '../native-chat/agent-session-journal/history-import/journal-replacement-items'
import { LEGACY_IMPORT_BLOCK_LIMITS } from '../native-chat/agent-session-journal/history-import/journal-transcript-import-limits'
import { HISTORY_CATCH_UP_MAX_IMPORT_BYTES } from '../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batches'
import { decodeAntigravityTranscriptRecord } from '../native-chat/transcript-decoding/transcript-line-decoders-antigravity'
import {
  formatAntigravityFileStamp,
  revalidateAntigravitySourceStamp,
  type AntigravityTranscriptSource
} from './antigravity-transcript-source-discovery'
import {
  digestAntigravityText,
  extractAntigravityMessageText,
  normalizeAntigravityText
} from './antigravity-transcript-prompt-digests'
import {
  createTranscriptStreamState,
  deleteTurnCheckpoint,
  loadValidTurnCheckpoint,
  materializeVisibleTurns,
  recordTranscriptStep,
  saveTurnCheckpoint,
  snapshotTurnAccumulator,
  type TranscriptStreamState,
  type TranscriptTurnCheckpoint,
  type TurnAccumulator
} from './antigravity-transcript-turn-checkpoint'
import type { AntigravityTranscriptTurn } from './antigravity-transcript-turn-matching'

const LINES_PER_YIELD = 256
const MAX_RAW_TRANSCRIPT_BYTES = 64 * 1024 * 1024
const MAX_RAW_TRANSCRIPT_LINES = 100_000
const READ_CHUNK_BYTES = 64 * 1024

export type ReadAntigravityTranscriptResult =
  | { ok: true; turns: AntigravityTranscriptTurn[] }
  | { ok: false; reason: 'malformed' | 'oversized' | 'too-large' | 'file-changed' }

type ReadFailure = 'malformed' | 'oversized' | 'too-large'

function isDamagedConversationRecord(record: Record<string, unknown>): boolean {
  const source = extractString(record.source)
  const type = extractString(record.type)
  const isUser =
    (source === 'USER_EXPLICIT' || source === 'USER') &&
    (type === 'USER_INPUT' || type === 'REQUEST')
  const isPlanner = source === 'MODEL' && type === 'PLANNER_RESPONSE'
  if (!isUser && !isPlanner) {
    return false
  }
  const step = typeof record.step_index === 'number' ? String(record.step_index) : record.step_index
  if (typeof step !== 'string' || !/^\d+$/.test(step)) {
    return true
  }
  // Tool-only and thinking-only PLANNER_RESPONSE steps omit `content`, which decodeAntigravityTranscriptRecord skips.
  return isPlanner && record.content === undefined ? false : typeof record.content !== 'string'
}

function extractFirstCloserUserRequest(content: unknown): string | undefined {
  if (typeof content !== 'string') {
    return undefined
  }
  const opener = '<USER_REQUEST>'
  const start = content.indexOf(opener)
  if (start === -1) {
    return undefined
  }
  const bodyStart = start + opener.length
  const firstEnd = content.indexOf('</USER_REQUEST>', bodyStart)
  if (firstEnd === -1 || firstEnd === content.lastIndexOf('</USER_REQUEST>')) {
    return undefined
  }
  return normalizeAntigravityText(content.slice(bodyStart, firstEnd)) || undefined
}

function applyDecodedLineText(acc: TurnAccumulator, trimmed: string): ReadFailure | null {
  const parsed = parseJsonObject(trimmed)
  if (!parsed || isDamagedConversationRecord(parsed)) {
    return 'malformed'
  }
  const decoded = decodeAntigravityTranscriptRecord(parsed)
  if (!decoded || (decoded.message.role !== 'user' && decoded.message.role !== 'assistant')) {
    return null
  }
  const body = legacyItemBody(decoded.message, LEGACY_IMPORT_BLOCK_LIMITS)
  const serializedBody = JSON.stringify(body)
  acc.retainedBytes += Buffer.byteLength(serializedBody, 'utf8') + 128
  if (acc.retainedBytes > HISTORY_CATCH_UP_MAX_IMPORT_BYTES) {
    return 'too-large'
  }
  const altFullText =
    decoded.message.role === 'user' ? extractFirstCloserUserRequest(parsed.content) : undefined
  recordTranscriptStep(acc, {
    recordId: decoded.recordId,
    role: decoded.message.role,
    body,
    bodyDigest: digestAntigravityText(serializedBody),
    fullText: normalizeAntigravityText(
      decoded.message.blocks.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n')
    ),
    boundedText: extractAntigravityMessageText(body).text,
    ...(altFullText !== undefined ? { altFullText } : {}),
    ...(decoded.message.timestamp != null ? { observedAt: decoded.message.timestamp } : {})
  })
  return null
}

function joinBuffers(chunks: Buffer[]): Buffer | null {
  return chunks.length === 0 ? null : chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks)
}

async function streamHandleLines(
  handle: FileHandle,
  readBuffer: Buffer,
  isMonolithic: boolean,
  state: TranscriptStreamState,
  hooks: { check: () => void; yieldTurn: () => Promise<void> }
): Promise<ReadFailure | null> {
  const { acc } = state
  const { check, yieldTurn } = hooks
  let position = isMonolithic ? state.committedByteOffset : 0
  let fileByteOffset = position
  let processedLines = 0
  let carryChunks: Buffer[] = []
  let carryBytes = 0
  let carryOversized = false

  const consumeLine = async (
    buf: Buffer | null,
    start: number,
    end: number,
    lineBytes: number,
    terminated: boolean
  ): Promise<ReadFailure | null> => {
    const totalBytes = lineBytes + (terminated ? 1 : 0)
    acc.rawBytes += totalBytes
    acc.rawLines++
    processedLines++
    if (acc.rawBytes > MAX_RAW_TRANSCRIPT_BYTES || acc.rawLines > MAX_RAW_TRANSCRIPT_LINES) {
      return 'too-large'
    }
    if (lineBytes > MAX_LEGACY_IMPORT_RECORD_BYTES) {
      return 'oversized'
    }
    if (buf) {
      const textEnd = end > start && buf[end - 1] === 0x0d ? end - 1 : end
      if (textEnd > start) {
        const failure = applyDecodedLineText(acc, buf.toString('utf8', start, textEnd))
        if (failure) {
          return failure
        }
      }
    }
    if (isMonolithic && terminated) {
      state.committedByteOffset = fileByteOffset + totalBytes
    }
    fileByteOffset += totalBytes
    return processedLines % LINES_PER_YIELD === 0 ? yieldTurn().then(() => null) : null
  }

  while (true) {
    check()
    const { bytesRead } = await handle.read(readBuffer, 0, READ_CHUNK_BYTES, position)
    check()
    if (bytesRead === 0) {
      break
    }
    position += bytesRead
    const chunk = readBuffer.subarray(0, bytesRead)
    let lineStart = 0
    while (lineStart < bytesRead) {
      const nlIndex = chunk.indexOf(0x0a, lineStart)
      if (nlIndex === -1) {
        break
      }
      check()
      const segmentLen = nlIndex - lineStart
      const lineBytes = carryBytes + segmentLen
      const oversized = carryOversized || lineBytes > MAX_LEGACY_IMPORT_RECORD_BYTES
      let lineBuf: Buffer | null = null
      let bufStart = 0
      let bufEnd = 0
      if (!oversized && carryChunks.length > 0) {
        if (segmentLen > 0) {
          carryChunks.push(chunk.subarray(lineStart, nlIndex))
        }
        lineBuf = joinBuffers(carryChunks)
        bufEnd = lineBuf?.byteLength ?? 0
      } else if (!oversized) {
        lineBuf = chunk
        bufStart = lineStart
        bufEnd = nlIndex
      }
      carryChunks = []
      carryBytes = 0
      carryOversized = false
      const failure = await consumeLine(lineBuf, bufStart, bufEnd, lineBytes, true)
      if (failure) {
        return failure
      }
      lineStart = nlIndex + 1
    }
    if (lineStart < bytesRead) {
      const tailLen = bytesRead - lineStart
      if (acc.rawBytes + carryBytes + tailLen > MAX_RAW_TRANSCRIPT_BYTES) {
        return 'too-large'
      }
      carryBytes += tailLen
      if (carryBytes > MAX_LEGACY_IMPORT_RECORD_BYTES) {
        carryOversized = true
        carryChunks = []
      } else {
        // Copy out of the shared read buffer before the next chunk overwrites it.
        carryChunks.push(Buffer.from(chunk.subarray(lineStart, bytesRead)))
      }
    }
  }

  if (carryBytes === 0 && !carryOversized) {
    return null
  }
  // Hold the incremental checkpoint strictly before any unterminated trailing write at EOF.
  if (isMonolithic && state.committedByteOffset > 0) {
    state.snapshot = snapshotTurnAccumulator(acc)
  }
  const trailing = carryOversized ? null : joinBuffers(carryChunks)
  return consumeLine(trailing, 0, trailing?.byteLength ?? 0, carryBytes, false)
}

export async function readAntigravityTranscriptTurns(input: {
  source: AntigravityTranscriptSource
  signal: AbortSignal
  check: () => void
  yieldTurn: () => Promise<void>
}): Promise<ReadAntigravityTranscriptResult> {
  const isMonolithic = !input.source.chunkDir && input.source.files.length === 1
  const readBuffer = Buffer.allocUnsafe(READ_CHUNK_BYTES)
  let state = createTranscriptStreamState(null)

  for (const filePath of input.source.files) {
    input.check()
    let handle: FileHandle
    try {
      handle = await open(filePath, 'r')
    } catch (error) {
      if (isENOENT(error)) {
        if (isMonolithic) {
          deleteTurnCheckpoint(filePath)
        }
        return { ok: false, reason: 'file-changed' }
      }
      throw error
    }
    try {
      input.check()
      const st: Stats | null = isMonolithic ? await handle.stat() : null
      input.check()
      if (st && !st.isFile()) {
        deleteTurnCheckpoint(filePath)
        return { ok: false, reason: 'file-changed' }
      }
      const stamp = st ? formatAntigravityFileStamp(st) : ''
      if (st && stamp !== input.source.stamp) {
        deleteTurnCheckpoint(filePath)
        return { ok: false, reason: 'file-changed' }
      }
      let validCached: TranscriptTurnCheckpoint | null = st
        ? await loadValidTurnCheckpoint(handle, filePath, st, stamp)
        : null
      input.check()
      if (validCached) {
        state = createTranscriptStreamState(validCached)
      }
      let failure = await streamHandleLines(handle, readBuffer, isMonolithic, state, input)
      if (failure && validCached) {
        deleteTurnCheckpoint(filePath)
        validCached = null
        state = createTranscriptStreamState(null)
        failure = await streamHandleLines(handle, readBuffer, isMonolithic, state, input)
      }
      if (st && (!failure || state.snapshot)) {
        const afterStamp = await revalidateAntigravitySourceStamp(input.source, input.signal)
        if (afterStamp !== input.source.stamp || afterStamp !== stamp) {
          if (!failure) {
            deleteTurnCheckpoint(filePath)
            return { ok: false, reason: 'file-changed' }
          }
        } else {
          await saveTurnCheckpoint(filePath, handle, validCached, st, stamp, state)
        }
      }
      if (failure) {
        return { ok: false, reason: failure }
      }
    } finally {
      await handle.close()
    }
  }

  if (
    !isMonolithic &&
    (await revalidateAntigravitySourceStamp(input.source, input.signal)) !== input.source.stamp
  ) {
    return { ok: false, reason: 'file-changed' }
  }
  return { ok: true, turns: materializeVisibleTurns(state.acc.turns) }
}
