import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { consumeCompleteJsonlLines } from '../../parsing/session-scanner-jsonl-reader'
import {
  MAX_SESSION_TRANSCRIPT_RECORD_BYTES,
  type SkippedTranscriptRecord
} from '../../transcripts/session-transcript-record-budget'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import type { FileWithMtime, SessionAccumulator } from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import {
  createAccumulator,
  finalizeSession,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import { addSessionContent } from '../../parsing/session-scanner-messages'
import { museSessionIdFromFilePath } from './session-scanner-muse-paths'
import { asRecord } from '../../parsing/session-record-fields'
import { extractString } from '#shared/text/trimmed-string'
import { readJsonObjectMembers } from '../../parsing/session-json-object'
import { isDateTimestamp } from '../../parsing/session-record-time'
import { museOrderingMs } from './muse-ordering-ms'
export { museOrderingMs } from './muse-ordering-ms'
import { createMuseUserTurnTracker, extractMuseRefillTexts } from './muse-user-turn-tracker'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'
import { numberValue } from '../../parsing/session-scanner-token-values'

type MuseDedupeState = ReturnType<typeof createMuseUserTurnTracker<number | null>>

const MUSE_ENVELOPE_FIELDS = new Set(['payload_type', 'recorded_at', 'payload', 'children'])
const MUSE_INTENT_FIELDS = new Set(['intent_id', 'refill_blocks'])
const MUSE_SESSION_PAYLOAD_FIELDS = new Set(['kind', 'run_id', 'event'])
const MUSE_EVENT_FIELDS = new Set(['kind', 'prompt', 'text', 'usage', 'model'])

function parseOptionalMember(members: ReadonlyMap<string, string>, key: string): unknown {
  const raw = members.get(key)
  return raw === undefined ? undefined : JSON.parse(raw)
}

function recordUserTurn(
  accumulator: SessionAccumulator,
  text: string,
  timestamp: number | null
): void {
  const dated = timestamp !== null && isDateTimestamp(timestamp)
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
  const text = intentMembers
    ? extractMuseRefillTexts(parseOptionalMember(intentMembers, 'refill_blocks'))[0]
    : undefined
  if (!intentMembers || !text) {
    return
  }
  dedupe.acceptIntent(extractString(parseOptionalMember(intentMembers, 'intent_id')))
  recordUserTurn(accumulator, text, recordedAtMs)
}

function consumeMuseSessionEventMembers(
  accumulator: SessionAccumulator,
  payloadRaw: string,
  recordedAtMs: number | null,
  dedupe: MuseDedupeState
): void {
  const payloadMembers = readJsonObjectMembers(payloadRaw, MUSE_SESSION_PAYLOAD_FIELDS)
  const eventRaw =
    payloadMembers && parseOptionalMember(payloadMembers, 'kind') === 'run'
      ? payloadMembers.get('event')
      : undefined
  const eventMembers =
    eventRaw === undefined ? null : readJsonObjectMembers(eventRaw, MUSE_EVENT_FIELDS)
  if (!payloadMembers || !eventMembers) {
    return
  }
  const kind = parseOptionalMember(eventMembers, 'kind')
  dedupe.observeRunEvent(
    kind,
    extractString(parseOptionalMember(payloadMembers, 'run_id')),
    parseOptionalMember(eventMembers, 'prompt'),
    () => recordedAtMs
  )
  switch (kind) {
    case 'assistant_message_committed': {
      const text = extractString(parseOptionalMember(eventMembers, 'text'))
      if (text) {
        accumulator.messageCount++
        const dated = recordedAtMs !== null && isDateTimestamp(recordedAtMs)
        addSessionContent(accumulator, 'assistant', text, dated ? recordedAtMs : undefined)
      }
      break
    }
    case 'model_completed': {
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

function createMuseLineConsumer(
  accumulator: SessionAccumulator,
  dedupe: MuseDedupeState
): (rawLine: string) => void {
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
  const dedupe = createMuseUserTurnTracker<number | null>(
    MAX_SESSION_TRANSCRIPT_RECORD_BYTES,
    (text, timestamp) => recordUserTurn(accumulator, text, timestamp)
  )
  const consumeLine = createMuseLineConsumer(accumulator, dedupe)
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
  if (dedupe.flushAll() && drain) {
    await waitForAiVaultScan(drain(), signal)
  }
  throwIfAiVaultScanCancelled(signal)
  return finalizeSession(accumulator, platform)
}
