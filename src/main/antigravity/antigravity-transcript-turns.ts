// Streams agy's transcript files into digest-backed turns with post-read stability validation.

import { createReadStream } from 'node:fs'
import { extractString } from '../../shared/text/trimmed-string'
import { parseJsonObject } from '../ai-vault/parsing/session-json-object'
import { legacyItemBody } from '../native-chat/agent-session-journal/history-import/journal-replacement-items'
import { MAX_LEGACY_IMPORT_RECORD_BYTES } from '../native-chat/agent-session-journal/history-import/journal-legacy-transcript-stream'
import { LEGACY_IMPORT_BLOCK_LIMITS } from '../native-chat/agent-session-journal/history-import/journal-transcript-import-limits'
import { HISTORY_CATCH_UP_MAX_IMPORT_BYTES } from '../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batches'
import { decodeAntigravityTranscriptLine } from '../native-chat/transcript-decoding/transcript-line-decoders-antigravity'
import { splitTranscriptStreamLines } from '../native-chat/transcript-streaming/transcript-stream-lines'
import {
  revalidateAntigravitySourceStamp,
  type AntigravityTranscriptSource
} from './antigravity-transcript-source-discovery'
import {
  digestAntigravityText,
  extractAntigravityMessageText,
  normalizeAntigravityText
} from './antigravity-transcript-prompt-digests'
import type {
  AntigravityTranscriptTurn,
  DecodedAntigravityStep
} from './antigravity-transcript-turn-matching'

const LINES_PER_YIELD = 256
const MAX_RAW_TRANSCRIPT_BYTES = 64 * 1024 * 1024
const MAX_RAW_TRANSCRIPT_LINES = 100_000
const OVERSIZED_SENTINEL = '__ORCA_OVERSIZED_LINE__'

export type ReadAntigravityTranscriptResult =
  | { ok: true; turns: AntigravityTranscriptTurn[] }
  | { ok: false; reason: 'malformed' | 'oversized' | 'too-large' | 'file-changed' }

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
  // Tool-only and thinking-only PLANNER_RESPONSE steps omit `content`, which decodeAntigravityTranscriptLine skips.
  if (isPlannerResponse && record.content === undefined) {
    return false
  }
  return typeof record.content !== 'string'
}

function extractFirstCloserAntigravityUserRequest(content: unknown): string | undefined {
  if (typeof content !== 'string') {
    return undefined
  }
  const opener = '<USER_REQUEST>'
  const startIndex = content.indexOf(opener)
  if (startIndex === -1) {
    return undefined
  }
  const bodyStart = startIndex + opener.length
  const firstEnd = content.indexOf('</USER_REQUEST>', bodyStart)
  const lastEnd = content.lastIndexOf('</USER_REQUEST>')
  if (firstEnd === -1 || firstEnd === lastEnd) {
    return undefined
  }
  const trimmed = normalizeAntigravityText(content.slice(bodyStart, firstEnd))
  return trimmed.length > 0 ? trimmed : undefined
}

function finalizeTranscriptTurn(
  user: DecodedAntigravityStep | null,
  assistants: DecodedAntigravityStep[]
): AntigravityTranscriptTurn {
  const fullAssist = normalizeAntigravityText(
    assistants
      .map((entry) => entry.fullText)
      .filter(Boolean)
      .join('\n')
  )
  const boundedAssist = normalizeAntigravityText(
    assistants
      .map((entry) => entry.boundedText)
      .filter(Boolean)
      .join('\n')
  )
  return {
    user,
    assistants,
    hasAssistText: fullAssist.length > 0 || boundedAssist.length > 0,
    fullAssistDigest: fullAssist.length > 0 ? digestAntigravityText(fullAssist) : null,
    boundedAssistDigest: boundedAssist.length > 0 ? digestAntigravityText(boundedAssist) : null
  }
}

export async function readAntigravityTranscriptTurns(input: {
  source: AntigravityTranscriptSource
  signal: AbortSignal
  check: () => void
  yieldTurn: () => Promise<void>
}): Promise<ReadAntigravityTranscriptResult> {
  const rawTurns: { user: DecodedAntigravityStep | null; assistants: DecodedAntigravityStep[] }[] =
    []
  const seenRecordIds = new Map<string, { turnIndex: number; assistantIndex?: number }>()
  let retainedBytes = 0
  let rawBytes = 0
  let rawLines = 0

  for (const filePath of input.source.files) {
    const stream = createReadStream(filePath)
    const onAbort = () => stream.destroy()
    input.signal.addEventListener('abort', onAbort, { once: true })
    if (input.signal.aborted) {
      stream.destroy()
    }
    try {
      for await (const { line, byteLength } of splitTranscriptStreamLines(
        stream,
        MAX_LEGACY_IMPORT_RECORD_BYTES,
        () => OVERSIZED_SENTINEL
      )) {
        input.check()
        rawBytes += byteLength
        rawLines++
        if (rawBytes > MAX_RAW_TRANSCRIPT_BYTES || rawLines > MAX_RAW_TRANSCRIPT_LINES) {
          return { ok: false, reason: 'too-large' }
        }
        if (line === OVERSIZED_SENTINEL) {
          return { ok: false, reason: 'oversized' }
        }
        const trimmed = line.endsWith('\r') ? line.slice(0, -1) : line
        if (trimmed.length > 0) {
          const parsedRecord = parseJsonObject(trimmed)
          if (!parsedRecord || isDamagedConversationRecord(parsedRecord)) {
            return { ok: false, reason: 'malformed' }
          }
          const decoded = decodeAntigravityTranscriptLine(trimmed)
          if (
            decoded &&
            (decoded.message.role === 'user' || decoded.message.role === 'assistant')
          ) {
            const fullText = normalizeAntigravityText(
              decoded.message.blocks
                .flatMap((block) => (block.type === 'text' ? [block.text] : []))
                .join('\n')
            )
            const body = legacyItemBody(decoded.message, LEGACY_IMPORT_BLOCK_LIMITS)
            const boundedText = extractAntigravityMessageText(body).text
            const serializedBody = JSON.stringify(body)
            const altFullText =
              decoded.message.role === 'user'
                ? extractFirstCloserAntigravityUserRequest(parsedRecord.content)
                : undefined
            const step: DecodedAntigravityStep = {
              recordId: decoded.recordId,
              role: decoded.message.role,
              body,
              bodyDigest: digestAntigravityText(serializedBody),
              fullText,
              boundedText,
              ...(altFullText !== undefined ? { altFullText } : {}),
              ...(decoded.message.timestamp != null
                ? { observedAt: decoded.message.timestamp }
                : {})
            }
            retainedBytes += Buffer.byteLength(serializedBody, 'utf8') + 128
            if (retainedBytes > HISTORY_CATCH_UP_MAX_IMPORT_BYTES) {
              return { ok: false, reason: 'too-large' }
            }
            const existing = seenRecordIds.get(step.recordId)
            if (existing) {
              const existingTurn = rawTurns[existing.turnIndex]
              if (existingTurn) {
                if (existing.assistantIndex === undefined && step.role === 'user') {
                  existingTurn.user = step
                } else if (existing.assistantIndex !== undefined && step.role === 'assistant') {
                  existingTurn.assistants[existing.assistantIndex] = step
                }
              }
            } else if (step.role === 'user') {
              seenRecordIds.set(step.recordId, { turnIndex: rawTurns.length })
              rawTurns.push({ user: step, assistants: [] })
            } else {
              let current = rawTurns.at(-1)
              if (!current) {
                current = { user: null, assistants: [] }
                rawTurns.push(current)
              }
              seenRecordIds.set(step.recordId, {
                turnIndex: rawTurns.length - 1,
                assistantIndex: current.assistants.length
              })
              current.assistants.push(step)
            }
          }
        }
        if (rawLines % LINES_PER_YIELD === 0) {
          await input.yieldTurn()
        }
      }
    } finally {
      input.signal.removeEventListener('abort', onAbort)
      stream.destroy()
    }
  }

  const afterStamp = await revalidateAntigravitySourceStamp(input.source, input.signal)
  if (afterStamp !== input.source.stamp) {
    return { ok: false, reason: 'file-changed' }
  }
  return {
    ok: true,
    // Orca journals `/compact` as a command turn excluded from journal turns; drop matching transcript steps so they cannot shift alignment.
    turns: rawTurns
      .filter((turn) => turn.user?.fullText !== '/compact')
      .map((turn) => finalizeTranscriptTurn(turn.user, turn.assistants))
  }
}
