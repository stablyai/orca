import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../../scan-lifecycle/ai-vault-scan-cancellation'
import {
  openTranscriptReadStream,
  wslGatedReadFile
} from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import { dirname } from 'node:path'
import { createInterface } from 'node:readline'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { grokTranscriptPathForMetadata } from '../../../../shared/ai-vault/session-display/ai-vault-session-log-resource'
import type { FileWithMtime, SessionAccumulator } from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import {
  createAccumulator,
  finalizeSession,
  sessionIdFromFileName,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import { addSessionContent, addSessionText } from '../../parsing/session-scanner-messages'
import {
  extractGrokFirstUserPromptText,
  stripGrokUserQueryEnvelope
} from './session-scanner-grok-user-text'
import { asRecord } from '../../parsing/session-record-fields'
import { extractString } from '../../../../shared/text/trimmed-string'
import { parseJsonObject } from '../../parsing/session-json-object'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'
import { numberValue } from '../../parsing/session-scanner-token-values'
import { consumeCompleteJsonlLines } from '../../parsing/session-scanner-jsonl-reader'

const GROK_PREVIEW_SCAN_LIMIT = 4096

export async function parseGrokSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  messages?: TranscriptMessageSink,
  signal?: AbortSignal
): Promise<AiVaultSession | null> {
  const parsed: unknown = JSON.parse(
    await waitForAiVaultScan(wslGatedReadFile(file.path, 'utf-8', 'scan', signal), signal)
  )
  const record = asRecord(parsed)
  if (!record) {
    return null
  }
  const info = asRecord(record.info)
  const sessionId = extractString(info?.id) ?? sessionIdFromFileName(dirname(file.path))
  const accumulator = createAccumulator({ agent: 'grok', file, sessionId, messages })
  accumulator.cwd = grokSessionCwd(record)
  accumulator.title =
    normalizeTitleText(extractString(record.generated_title) ?? '') ??
    normalizeTitleText(extractString(record.session_summary) ?? '')
  accumulator.model = extractString(record.current_model_id)
  accumulator.branch = extractString(record.head_branch)
  accumulator.messageCount =
    numberValue(record.num_chat_messages) || numberValue(record.num_messages)
  updateTimeline(accumulator, extractString(record.created_at))
  updateTimeline(accumulator, extractString(record.updated_at))
  updateTimeline(accumulator, extractString(record.last_active_at))
  await consumeGrokChatHistory(accumulator, grokTranscriptPathForMetadata(file.path), signal)
  return finalizeSession(accumulator, platform)
}

/** Scope discovery reads cwd from the summary without opening history. */
export function grokSessionCwd(summary: Record<string, unknown>): string | null {
  return extractString(asRecord(summary.info)?.cwd)
}

// Grok shows these synthetic user rows as prompts; other reasons are runtime-injected (reminders, wakes).
const GROK_PROMPT_SYNTHETIC_REASONS = new Set([
  'interjection',
  'scheduler_fired',
  'agent_message',
  'parent_agent_message',
  'parent_human_message'
])

async function consumeGrokChatHistory(
  accumulator: SessionAccumulator,
  transcriptPath: string,
  signal?: AbortSignal
): Promise<void> {
  if (accumulator.messages.active && accumulator.messages.atRecord) {
    const read = await consumeCompleteJsonlLines({
      path: transcriptPath,
      start: 0,
      signal,
      onLine: (line, offset) => {
        accumulator.messages.atRecord?.(offset)
        consumeGrokChatLine(accumulator, line)
      },
      drain: () => accumulator.messages.drain?.() ?? Promise.resolve()
    }).catch((error: unknown) => {
      rethrowGrokHistoryRefusal(error, signal)
      return null
    })
    if (read?.trailingPartialLine) {
      accumulator.messages.atRecord(read.consumedThrough)
      consumeGrokChatLine(accumulator, read.trailingPartialLine)
    }
    return
  }
  const input = openTranscriptReadStream(transcriptPath, { encoding: 'utf-8' }, 'scan', signal)
  const lines = createInterface({ input, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      await waitForAiVaultScan(accumulator.messages.drain?.() ?? Promise.resolve(), signal)
      consumeGrokChatLine(accumulator, line)
    }
  } catch (error) {
    rethrowGrokHistoryRefusal(error, signal)
  } finally {
    // readline.close() leaves its input open; destroy the gated stream after read failures too.
    lines.close()
    input.destroy()
  }
}

function consumeGrokChatLine(accumulator: SessionAccumulator, line: string): void {
  const record = parseJsonObject(line)
  const role = extractString(record?.type)
  if (!record || (role !== 'user' && role !== 'assistant')) {
    return
  }
  if (role === 'user') {
    const syntheticReason = extractString(record.synthetic_reason)
    if (syntheticReason && !GROK_PROMPT_SYNTHETIC_REASONS.has(syntheticReason)) {
      return
    }
    const text = extractGrokFirstUserPromptText(record.content)
    if (text) {
      accumulator.title ??= normalizeTitleText(text)
      addSessionText(accumulator, {
        role,
        text,
        timestamp: record.timestamp,
        previewScanLimit: GROK_PREVIEW_SCAN_LIMIT
      })
    }
    return
  }
  addSessionContent(
    accumulator,
    role,
    typeof record.content === 'string'
      ? stripGrokUserQueryEnvelope(record.content)
      : record.content,
    record.timestamp,
    {
      previewScanLimit: GROK_PREVIEW_SCAN_LIMIT
    }
  )
}

function rethrowGrokHistoryRefusal(error: unknown, signal?: AbortSignal): void {
  throwIfAiVaultScanCancelled(signal)
  // Summary-only sessions can list; a WSL refusal must not be cached as a complete history.
  if (
    error instanceof WslTranscriptFsError ||
    (error instanceof Error && error.name === 'AbortError')
  ) {
    throw error
  }
}
