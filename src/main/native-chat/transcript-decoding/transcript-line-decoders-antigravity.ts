import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { extractAntigravityUserRequest } from '#shared/agent-hook-listener/transcript-lines'
import { stripAntigravityOrcaContextPrefix } from '#shared/agent-session/view/messages/antigravity-orca-context-prefix'
import { extractString } from '#shared/text/trimmed-string'
import { timestampMs } from '../../ai-vault/parsing/session-record-time'

export function isAntigravitySystemMessageRecord(record: Record<string, unknown>): boolean {
  return extractString(record.type) === 'SYSTEM_MESSAGE'
}

/** agy says it threw away the model step before this record and will try again. */
export function isAntigravityDiscardedAttemptRecord(record: Record<string, unknown>): boolean {
  return (
    extractString(record.source) === 'SYSTEM' &&
    extractString(record.type) === 'ERROR_MESSAGE' &&
    extractString(record.error)?.startsWith('A response attempt was discarded') === true
  )
}

/** After one of these, a discard no longer means an earlier model step. */
export function startsNextAntigravityAttempt(record: Record<string, unknown>): boolean {
  const type = extractString(record.type)
  return (
    type === 'PLANNER_RESPONSE' ||
    type === 'USER_INPUT' ||
    type === 'REQUEST' ||
    type === 'SYSTEM_MESSAGE'
  )
}

/** Image refs from a media-only agy USER_INPUT; empty text still keeps the turn aligned. */
function antigravityMediaOnlyUserBlocks(
  record: Record<string, unknown>
): NativeChatMessage['blocks'] | null {
  if (!Array.isArray(record.media) || record.media.length === 0) {
    return null
  }
  const blocks = record.media.flatMap((entry) => {
    if (!entry || typeof entry !== 'object' || !('uri' in entry)) {
      return []
    }
    const path = extractString(entry.uri)
    return path ? [{ type: 'image-ref' as const, path }] : []
  })
  return blocks.length > 0 ? blocks : [{ type: 'text', text: '' }]
}

export function decodeAntigravityTranscriptRecord(
  record: Record<string, unknown>
): { recordId: string; message: NativeChatMessage; failed?: true } | null {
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
    const blocks = text ? [{ type: 'text' as const, text }] : antigravityMediaOnlyUserBlocks(record)
    return blocks
      ? {
          recordId,
          message: {
            id: recordId,
            role: 'user',
            blocks,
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
      },
      ...(extractString(record.status) === 'ERROR' ? { failed: true as const } : {})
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
