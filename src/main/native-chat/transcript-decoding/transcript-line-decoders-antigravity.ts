import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { extractAntigravityUserRequest } from '#shared/agent-hook-listener/transcript-lines'
import { stripAntigravityOrcaContextPrefix } from '#shared/agent-session/view/messages/antigravity-orca-context-prefix'
import { extractString } from '#shared/text/trimmed-string'
import { timestampMs } from '../../ai-vault/parsing/session-record-time'

function stepIndex(record: Record<string, unknown>): number | undefined {
  const raw = record.step_index
  const index = typeof raw === 'string' && /^(0|[1-9]\d*)$/.test(raw) ? Number(raw) : raw
  return typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 ? index : undefined
}

export function antigravityLimitedStep(record: Record<string, unknown>): number | undefined {
  return record.source === 'MODEL' &&
    record.type === 'PLANNER_RESPONSE' &&
    record.status === 'ERROR' &&
    record.error === 'response exceeded the output token limit'
    ? stepIndex(record)
    : undefined
}

// A terminal error can still contain useful partial output. Only agy's next system step can retract it.
export function antigravityDiscardsStep(record: Record<string, unknown>, step: number): boolean {
  return (
    record.source === 'SYSTEM' &&
    record.type === 'ERROR_MESSAGE' &&
    record.status === 'DONE' &&
    stepIndex(record) === step + 1 &&
    typeof record.error === 'string' &&
    /^A response attempt was discarded because its combined reasoning and output exceeded the output token limit(?:\r?\n|$)/.test(
      record.error
    )
  )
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

/** User message copy holding `savedText` when it differs from the decoded prompt and either exceeds `maxBytes`, for matching older truncated imports. */
export function oversizedSavedAntigravityUserMessage(
  savedText: string,
  message: NativeChatMessage,
  maxBytes: number
): NativeChatMessage | null {
  const first = message.blocks[0]
  return message.role === 'user' &&
    first?.type === 'text' &&
    first.text !== savedText &&
    [first.text, savedText].some((text) => Buffer.byteLength(text, 'utf8') > maxBytes)
    ? { ...message, blocks: [{ type: 'text', text: savedText }] }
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
