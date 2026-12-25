import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { consumeCompleteJsonlLines } from '../../parsing/session-scanner-jsonl-reader'
import type { SkippedTranscriptRecord } from '../../transcripts/session-transcript-record-budget'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type { FileWithMtime, SessionAccumulator } from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import {
  createAccumulator,
  finalizeSession,
  sessionIdFromFileName,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import { addSessionText } from '../../parsing/session-scanner-messages'
import { asRecord } from '../../parsing/session-record-fields'
import { extractString } from '../../../../shared/text/trimmed-string'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'
import { numberValue } from '../../parsing/session-scanner-token-values'

type ParserSessionOptions = {
  messages?: TranscriptMessageSink
}

/**
 * CodeM appends one JSON object per line to `$CODEM_HOME/sessions/<cwd hash>/<session id>.jsonl`
 * (checked on 0.1.295). The header carries cwd, model and start time; a turn is `user_message`,
 * `thinking`, `assistant_text`, `tool_call`/`tool_result` and a closing `turn_end`, with `usage`
 * records between them. Everything else (`hook_execution`, `governance_event`, `checkpoint`,
 * `file_read`, `tool_guard_result`, `turn_request`/`turn_response`) is bookkeeping, not conversation.
 */
export async function parseCodemSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  messages?: TranscriptMessageSink,
  signal?: AbortSignal,
  onSkippedRecords?: (records: SkippedTranscriptRecord[]) => void
): Promise<AiVaultSession | null> {
  const accumulator = createCodemAccumulator(file, { messages })
  const consumeLine = createCodemLineConsumer(accumulator)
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

export function parseCodemSessionContent(
  file: FileWithMtime,
  content: string,
  platform: NodeJS.Platform = process.platform,
  options: ParserSessionOptions = {}
): AiVaultSession | null {
  const accumulator = createCodemAccumulator(file, options)
  const consumeLine = createCodemLineConsumer(accumulator)
  let start = 0
  while (start <= content.length) {
    const end = content.indexOf('\n', start)
    const line = content.slice(start, end === -1 ? content.length : end)
    consumeLine(line)
    if (end === -1) {
      break
    }
    start = end + 1
  }
  return finalizeSession(accumulator, platform)
}

function createCodemAccumulator(
  file: FileWithMtime,
  options: ParserSessionOptions
): ReturnType<typeof createAccumulator> {
  return createAccumulator({
    agent: 'codem',
    file,
    sessionId: sessionIdFromFileName(file.path),
    messages: options.messages
  })
}

function createCodemLineConsumer(accumulator: SessionAccumulator): (line: string) => void {
  return (line) => {
    const text = line.trim()
    if (!text) {
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return
    }
    const record = asRecord(parsed)
    if (!record) {
      return
    }
    consumeCodemRecord(accumulator, record)
  }
}

function consumeCodemRecord(
  accumulator: SessionAccumulator,
  record: Record<string, unknown>
): void {
  const type = record.type
  switch (type) {
    case 'header': {
      accumulator.cwd = extractString(record.cwd) ?? accumulator.cwd
      accumulator.model = extractString(record.model) ?? accumulator.model
      updateTimeline(accumulator, record.started_at)
      return
    }
    case 'user_message': {
      const content = extractString(record.content) ?? ''
      updateTimeline(accumulator, record.at)
      accumulator.messageCount++
      // The job text names the chat; a session with no user message keeps its generated title.
      accumulator.title ??= normalizeTitleText(content) || null
      addSessionText(accumulator, { role: 'user', text: content, timestamp: record.at })
      return
    }
    case 'assistant_text': {
      // Empty text may arrive for a turn that only called tools.
      const content = extractString(record.text) ?? ''
      if (!content) {
        return
      }
      updateTimeline(accumulator, record.at)
      accumulator.messageCount++
      addSessionText(accumulator, { role: 'assistant', text: content, timestamp: record.at })
      return
    }
    case 'tool_call': {
      const name = extractString(record.name)
      if (!name) {
        return
      }
      updateTimeline(accumulator, record.at)
      addSessionText(accumulator, { role: 'tool', text: name, timestamp: record.at })
      return
    }
    case 'usage': {
      accumulator.totalTokens +=
        numberValue(record.input_tokens) + numberValue(record.output_tokens)
      return
    }
    case 'turn_end':
      updateTimeline(accumulator, record.at)
  }
}
