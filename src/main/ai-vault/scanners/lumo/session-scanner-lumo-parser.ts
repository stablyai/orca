import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { extractString } from '../../../../shared/text/trimmed-string'
import { lumoMessageText, lumoSessionHeader } from '../../../lumo/lumo-session-transcript'
import { parseJsonObject } from '../../parsing/session-json-object'
import { asRecord } from '../../parsing/session-record-fields'
import {
  accumulatorFoldResumeState,
  createAccumulator,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import { consumeCompleteJsonlLines } from '../../parsing/session-scanner-jsonl-reader'
import { addSessionText } from '../../parsing/session-scanner-messages'
import {
  normalizeExplicitTitleText,
  normalizeTitleText
} from '../../parsing/session-scanner-text-normalization'
import { numberValue } from '../../parsing/session-scanner-token-values'
import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../../scan-lifecycle/ai-vault-scan-cancellation'
import type {
  FileWithMtime,
  ResumableSessionParseState,
  SessionAccumulator
} from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import type { SkippedTranscriptRecord } from '../../transcripts/session-transcript-record-budget'

function consumeLumoLine(accumulator: SessionAccumulator, line: string): void {
  const record = parseJsonObject(line)
  const body = asRecord(record?.body)
  if (!record || !body) {
    return
  }
  const { kind, ts } = record
  if (!accumulator.sessionId) {
    const header = lumoSessionHeader(record)
    if (!header) {
      return
    }
    accumulator.sessionId = header.sessionId
    accumulator.cwd = header.cwd
    accumulator.model = header.model
    updateTimeline(accumulator, ts)
    return
  }
  updateTimeline(accumulator, ts)
  if (kind === 'name') {
    accumulator.title = normalizeExplicitTitleText(extractString(body.name) ?? '')
    return
  }
  if (kind === 'model') {
    accumulator.model = extractString(body.model) ?? accumulator.model
    return
  }
  if (kind !== 'user' && kind !== 'assistant') {
    return
  }
  if (kind === 'assistant') {
    const usage = asRecord(body.usage)
    accumulator.totalTokens +=
      numberValue(usage?.prompt_tokens) + numberValue(usage?.completion_tokens)
  }
  const text = lumoMessageText(kind, body.text)
  if (!text) {
    return
  }
  if (kind === 'user') {
    accumulator.fallbackTitle ??= normalizeTitleText(text)
  }
  accumulator.messageCount++
  addSessionText(accumulator, { role: kind, text, timestamp: ts })
}

export function createLumoSessionResumeState(
  file: FileWithMtime,
  messages?: TranscriptMessageSink
): ResumableSessionParseState {
  return accumulatorFoldResumeState(
    createAccumulator({ agent: 'lumo', file, sessionId: '', messages }),
    consumeLumoLine
  )
}

export async function parseLumoSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform,
  messages?: TranscriptMessageSink,
  signal?: AbortSignal,
  onSkippedRecords?: (records: SkippedTranscriptRecord[]) => void
): Promise<AiVaultSession | null> {
  const state = createLumoSessionResumeState(file, messages)
  const drain = messages?.drain?.bind(messages)
  const { trailingPartialLine, skippedRecords } = await consumeCompleteJsonlLines({
    path: file.path,
    start: 0,
    onLine: state.consumeLine,
    drain,
    signal
  })
  if (skippedRecords.length > 0) {
    onSkippedRecords?.(skippedRecords)
  }
  if (trailingPartialLine) {
    state.consumeLine(trailingPartialLine)
    if (drain) {
      await waitForAiVaultScan(drain(), signal)
    }
  }
  throwIfAiVaultScanCancelled(signal)
  return state.finalize(platform)
}
