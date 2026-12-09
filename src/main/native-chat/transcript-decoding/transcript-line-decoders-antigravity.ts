import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import { extractAntigravityUserRequest } from '../../../shared/agent-hook-listener/transcript-lines'
import { isQuietBotResult } from '../../../shared/bot-quiet-result'
import { extractString } from '../../../shared/text/trimmed-string'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { timestampMs } from '../../ai-vault/parsing/session-record-time'
import { stripAntigravityOrcaContextPrefix } from './antigravity-orca-context-strip'

/** One agy transcript step as chat history: the person's request or the model's reply text.
 *  Tool steps, system notices and checkpoints stay in agy's own conversation, which the chat
 *  resumes, so only the conversation's words are shown. */
export function decodeAntigravityTranscriptLine(
  line: string
): { recordId: string; message: NativeChatMessage } | null {
  const record = parseJsonObject(line)
  return record ? decodeAntigravityTranscriptRecord(record) : null
}

export type DecodedAntigravityReconcileRecord =
  | { recordId: string; message: NativeChatMessage; rawText: string; hidden?: false }
  | { recordId: string; rawText: string; timestamp: number | null; hidden: true }

export function decodeAntigravityTranscriptRecord(
  record: Record<string, unknown>
): { recordId: string; message: NativeChatMessage } | null {
  const decoded = decodeAntigravityTranscriptRecordForReconcile(record)
  return decoded && !decoded.hidden
    ? { recordId: decoded.recordId, message: decoded.message }
    : null
}

/** Decodes an agy step for reconciliation, retaining raw text and hidden context-only user boundaries. */
export function decodeAntigravityTranscriptRecordForReconcile(
  record: Record<string, unknown>
): DecodedAntigravityReconcileRecord | null {
  // Some agy builds write the step index as a string.
  const step = typeof record.step_index === 'number' ? String(record.step_index) : record.step_index
  if (typeof step !== 'string' || !/^\d+$/.test(step)) {
    return null
  }
  const source = extractString(record.source)
  const type = extractString(record.type)
  const content = typeof record.content === 'string' ? record.content : ''
  const parsedTime = timestampMs(record.created_at)
  const timestamp = Number.isFinite(parsedTime) ? parsedTime : null
  const recordId = `step:${step}`
  if (
    (source === 'USER_EXPLICIT' || source === 'USER') &&
    (type === 'USER_INPUT' || type === 'REQUEST')
  ) {
    const raw = extractAntigravityUserRequest(content)
    if (!raw) {
      return null
    }
    const text = stripAntigravityOrcaContextPrefix(raw)
    if (!text) {
      return { recordId, rawText: raw, timestamp, hidden: true }
    }
    return {
      recordId,
      rawText: raw,
      message: {
        id: recordId,
        role: 'user',
        blocks: [{ type: 'text', text }],
        timestamp,
        source: 'transcript'
      }
    }
  }
  if (
    source === 'MODEL' &&
    type === 'PLANNER_RESPONSE' &&
    content.trim() &&
    !isQuietBotResult(content)
  ) {
    const model = extractString(record.model)
    return {
      recordId,
      rawText: content,
      message: {
        id: recordId,
        role: 'assistant',
        blocks: [{ type: 'text', text: content }],
        timestamp,
        source: 'transcript',
        ...(model ? { model } : {})
      }
    }
  }
  return null
}
