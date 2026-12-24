import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import { extractAntigravityUserRequest } from '../../../shared/agent-hook-listener/transcript-lines'
import { stripAntigravityOrcaContextPrefix } from '../../../shared/agent-session/view/messages/antigravity-orca-context-prefix'
import { extractString } from '../../../shared/text/trimmed-string'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { timestampMs } from '../../ai-vault/parsing/session-record-time'

/** One agy transcript step as chat history: the person's request or the model's reply text.
 *  Tool steps, system notices and checkpoints stay in agy's own conversation, which the chat
 *  resumes, so only the conversation's words are shown. */
export function decodeAntigravityTranscriptLine(
  line: string
): { recordId: string; message: NativeChatMessage } | null {
  const record = parseJsonObject(line)
  return record ? decodeAntigravityTranscriptRecord(record) : null
}

export function isAntigravitySystemMessageRecord(record: Record<string, unknown>): boolean {
  return extractString(record.type) === 'SYSTEM_MESSAGE'
}

export function decodeAntigravityTranscriptRecord(
  record: Record<string, unknown>
): { recordId: string; message: NativeChatMessage } | null {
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
    // Retain raw text when only Orca context exists so at-rest reconciliation keeps turn alignment;
    // display projection hides pure-context imported user items.
    const text = raw ? stripAntigravityOrcaContextPrefix(raw) || raw : ''
    return text
      ? {
          recordId,
          message: {
            id: recordId,
            role: 'user',
            blocks: [{ type: 'text', text }],
            timestamp,
            source: 'transcript'
          }
        }
      : null
  }
  if (source === 'MODEL' && type === 'PLANNER_RESPONSE' && content.trim()) {
    const model = extractString(record.model)
    return {
      recordId,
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

/** Raw unstripped text of a decoded record so reconciliation digests stay aligned with native prompts. */
export function rawAntigravityTranscriptText(
  record: Record<string, unknown>,
  message: NativeChatMessage
): string {
  if (message.role === 'user' && typeof record.content === 'string') {
    const raw = extractAntigravityUserRequest(record.content)
    if (raw !== undefined) {
      return raw
    }
  }
  return message.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
}

/** Unstripped user message copy when stripping changed a prompt exceeding `maxBytes`, for matching pre-fix truncated imports. */
export function oversizedRawAntigravityUserMessage(
  rawText: string,
  message: NativeChatMessage,
  maxBytes: number
): NativeChatMessage | null {
  const first = message.blocks[0]
  return message.role === 'user' &&
    first?.type === 'text' &&
    first.text !== rawText &&
    Buffer.byteLength(rawText, 'utf8') > maxBytes
    ? { ...message, blocks: [{ type: 'text', text: rawText }] }
    : null
}

/** First-closer fallback when `<ADDITIONAL_METADATA>` also holds a literal `</USER_REQUEST>` tag. */
export function extractFirstCloserAntigravityUserRequest(content: unknown): string | undefined {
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
  const trimmed = content.slice(bodyStart, firstEnd).replace(/\r\n?/g, '\n').trim()
  return trimmed.length > 0 ? trimmed : undefined
}
