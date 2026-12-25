import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { consumeCompleteJsonlLines } from '../../parsing/session-scanner-jsonl-reader'
import {
  MAX_SESSION_TRANSCRIPT_RECORD_BYTES,
  type SkippedTranscriptRecord
} from '../../transcripts/session-transcript-record-budget'
import { withoutByteOrderMark } from '../../../../shared/text/byte-order-mark'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { FileWithMtime, SessionAccumulator } from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import {
  createAccumulator,
  finalizeSession,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import { addSessionContent } from '../../parsing/session-scanner-messages'
import { museSessionIdFromFilePath } from './session-scanner-muse-paths'
import { arrayValue, asRecord } from '../../parsing/session-record-fields'
import { extractString } from '../../../../shared/text/trimmed-string'
import { readJsonObjectMembers } from '../../parsing/session-json-object'
import { isDateTimestamp, timestampMs } from '../../parsing/session-record-time'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'
import { numberValue } from '../../parsing/session-scanner-token-values'

type ParserSessionOptions = {
  executionHostId?: ExecutionHostId
  executionHostPlatform?: NodeJS.Platform | null
}

type MuseDedupeState = { text: string | null; ms: number | null; pendingIntent: boolean }

const MUSE_ENVELOPE_FIELDS = new Set(['payload_type', 'recorded_at', 'payload', 'children'])
const MUSE_INTENT_FIELDS = new Set(['refill_blocks', 'model_messages'])
const MUSE_SESSION_PAYLOAD_FIELDS = new Set(['event'])
const MUSE_EVENT_FIELDS = new Set(['kind', 'prompt', 'text', 'usage', 'model'])

// Keep numeric ordering for intent matching. Only calendar dates belong on the timeline.
export function museOrderingMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 1e14) {
    return Math.floor(value / 1000)
  }
  const parsed = timestampMs(value)
  return Number.isFinite(parsed) ? parsed : null
}

function parseOptionalMember(members: ReadonlyMap<string, string>, key: string): unknown {
  const raw = members.get(key)
  return raw === undefined ? undefined : JSON.parse(raw)
}

function firstTextBlock(value: unknown): string | null {
  for (const block of arrayValue(value)) {
    const text = extractString(asRecord(block)?.text)
    if (text) {
      return text
    }
  }
  return null
}

function foldUserTurn(
  accumulator: SessionAccumulator,
  text: string | null,
  timestamp: number | null,
  dedupe: MuseDedupeState,
  // Deduplicate run.started fallback against accepted intent; repeated intent records still count as new turns.
  skipIfDuplicate: boolean
): void {
  if (!text) {
    return
  }
  const dated = timestamp !== null && isDateTimestamp(timestamp)
  if (
    skipIfDuplicate &&
    dedupe.text === text &&
    dedupe.ms !== null &&
    timestamp !== null &&
    (dedupe.pendingIntent || (dated && isDateTimestamp(dedupe.ms))) &&
    Math.abs(timestamp - dedupe.ms) < 60_000
  ) {
    dedupe.pendingIntent = false
    return
  }
  dedupe.pendingIntent = !skipIfDuplicate
  dedupe.text = text
  dedupe.ms = timestamp
  accumulator.messageCount++
  accumulator.title ??= normalizeTitleText(text)
  addSessionContent(accumulator, 'user', text, dated ? timestamp : undefined)
}

function consumeMuseIntentMembers(
  accumulator: SessionAccumulator,
  payloadRaw: string,
  recordedAtMs: number | null,
  dedupe: MuseDedupeState
): void {
  const intentMembers = readJsonObjectMembers(payloadRaw, MUSE_INTENT_FIELDS)
  if (!intentMembers) {
    return
  }
  let text = firstTextBlock(parseOptionalMember(intentMembers, 'refill_blocks'))
  if (!text) {
    for (const message of arrayValue(parseOptionalMember(intentMembers, 'model_messages'))) {
      text = firstTextBlock(asRecord(message)?.content)
      if (text) {
        break
      }
    }
  }
  foldUserTurn(accumulator, text, recordedAtMs, dedupe, false)
}

function consumeMuseSessionEventMembers(
  accumulator: SessionAccumulator,
  payloadRaw: string,
  recordedAtMs: number | null,
  dedupe: MuseDedupeState
): void {
  const eventRaw = readJsonObjectMembers(payloadRaw, MUSE_SESSION_PAYLOAD_FIELDS)?.get('event')
  const eventMembers =
    eventRaw === undefined ? null : readJsonObjectMembers(eventRaw, MUSE_EVENT_FIELDS)
  if (!eventMembers) {
    return
  }
  switch (parseOptionalMember(eventMembers, 'kind')) {
    case 'started':
      foldUserTurn(
        accumulator,
        extractString(parseOptionalMember(eventMembers, 'prompt')),
        recordedAtMs,
        dedupe,
        true
      )
      break
    case 'assistant_message_committed': {
      dedupe.pendingIntent = false
      const text = extractString(parseOptionalMember(eventMembers, 'text'))
      if (text) {
        accumulator.messageCount++
        const dated = recordedAtMs !== null && isDateTimestamp(recordedAtMs)
        addSessionContent(accumulator, 'assistant', text, dated ? recordedAtMs : undefined)
      }
      break
    }
    case 'model_completed': {
      dedupe.pendingIntent = false
      const usage = asRecord(parseOptionalMember(eventMembers, 'usage'))
      accumulator.totalTokens +=
        numberValue(usage?.input_tokens) + numberValue(usage?.output_tokens)
      accumulator.model ??= extractString(parseOptionalMember(eventMembers, 'model'))
      break
    }
    default:
      break
  }
}

function parsePayloadRecord(payloadRaw: string): Record<string, unknown> | null {
  return asRecord(asRecord(JSON.parse(payloadRaw))?.record)
}

// Parse only top-level fields needed for Session History so large tool/delta payloads never materialize on heap.
function consumeMuseRecordJson(
  accumulator: SessionAccumulator,
  jsonLine: string,
  dedupe: MuseDedupeState
): void {
  const members = readJsonObjectMembers(jsonLine, MUSE_ENVELOPE_FIELDS)
  if (!members) {
    return
  }
  let recordedAtMs: number | null
  let payloadType: string | null
  try {
    const childrenValue = parseOptionalMember(members, 'children')
    if (Array.isArray(childrenValue)) {
      for (const child of childrenValue) {
        const raw = asRecord(child)?.record_json
        if (typeof raw === 'string') {
          consumeMuseRecordJson(accumulator, raw, dedupe)
        } else if (asRecord(raw)) {
          consumeMuseRecordJson(accumulator, JSON.stringify(raw), dedupe)
        }
      }
      return
    }
    recordedAtMs = museOrderingMs(parseOptionalMember(members, 'recorded_at'))
    payloadType = extractString(parseOptionalMember(members, 'payload_type'))
  } catch {
    return
  }
  if (recordedAtMs !== null && isDateTimestamp(recordedAtMs)) {
    updateTimeline(accumulator, recordedAtMs)
  }
  const payloadRaw = members.get('payload')
  if (payloadRaw === undefined || payloadType === null) {
    return
  }
  try {
    switch (payloadType) {
      case 'runtime.session.metadata':
      case 'runtime.session.route_facts':
        accumulator.cwd ??= extractString(
          parsePayloadRecord(payloadRaw)?.[
            payloadType === 'runtime.session.metadata' ? 'workspace_root' : 'cwd'
          ]
        )
        break
      case 'session.workspace_branch.observed':
        accumulator.branch ??= extractString(
          asRecord(parsePayloadRecord(payloadRaw)?.reference)?.name
        )
        break
      case 'run.model.configured':
        accumulator.model ??= extractString(parsePayloadRecord(payloadRaw)?.model_id)
        break
      case 'runtime.user_intent.accepted':
        consumeMuseIntentMembers(accumulator, payloadRaw, recordedAtMs, dedupe)
        break
      case 'runtime.session':
        consumeMuseSessionEventMembers(accumulator, payloadRaw, recordedAtMs, dedupe)
        break
      default:
        break
    }
  } catch {
    // Ignore malformed payload fragments after recording valid timeline metadata.
  }
}

function isOversizedMuseLine(line: string): boolean {
  return (
    line.length * 3 > MAX_SESSION_TRANSCRIPT_RECORD_BYTES &&
    Buffer.byteLength(line, 'utf-8') > MAX_SESSION_TRANSCRIPT_RECORD_BYTES
  )
}

function createMuseLineConsumer(accumulator: SessionAccumulator): (rawLine: string) => void {
  const dedupe: MuseDedupeState = { text: null, ms: null, pendingIntent: false }
  let stripLeadingBom = true
  return (rawLine: string): void => {
    const line = stripLeadingBom ? withoutByteOrderMark(rawLine) : rawLine
    stripLeadingBom = false
    if (!line.trim() || isOversizedMuseLine(line)) {
      return
    }
    consumeMuseRecordJson(accumulator, line, dedupe)
  }
}

function createMuseAccumulator(
  file: FileWithMtime,
  messages?: TranscriptMessageSink
): SessionAccumulator {
  return createAccumulator({
    agent: 'muse',
    file,
    sessionId: museSessionIdFromFilePath(file.path),
    messages
  })
}

export async function parseMuseSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  messages?: TranscriptMessageSink,
  signal?: AbortSignal,
  onSkippedRecords?: (records: SkippedTranscriptRecord[]) => void
): Promise<AiVaultSession | null> {
  const accumulator = createMuseAccumulator(file, messages)
  const consumeLine = createMuseLineConsumer(accumulator)
  const drain = messages?.drain?.bind(messages)
  const { trailingPartialLine, skippedRecords } = await consumeCompleteJsonlLines({
    path: file.path,
    start: 0,
    onLine: consumeLine,
    drain,
    signal
  })
  if (skippedRecords.length > 0) {
    onSkippedRecords?.(skippedRecords)
  }
  if (trailingPartialLine) {
    consumeLine(trailingPartialLine)
    if (drain) {
      await waitForAiVaultScan(drain(), signal)
    }
  }
  throwIfAiVaultScanCancelled(signal)
  return finalizeSession(accumulator, platform)
}

export function parseMuseSessionContent(
  file: FileWithMtime,
  content: string,
  platform: NodeJS.Platform = process.platform,
  options: ParserSessionOptions = {},
  messages?: TranscriptMessageSink
): AiVaultSession | null {
  const accumulator = createMuseAccumulator(file, messages)
  const consumeLine = createMuseLineConsumer(accumulator)
  let start = 0
  while (start <= content.length) {
    const newline = content.indexOf('\n', start)
    const end = newline === -1 ? content.length : newline
    const lineEnd = end > start && content.charCodeAt(end - 1) === 13 ? end - 1 : end
    consumeLine(content.slice(start, lineEnd))
    if (newline === -1) {
      break
    }
    start = newline + 1
  }
  return finalizeSession(accumulator, platform, options)
}
