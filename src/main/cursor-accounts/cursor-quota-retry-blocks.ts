import { fileURLToPath } from 'node:url'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'

export type CursorQuotaRetryBlock =
  | { type: 'text'; text: string }
  | { type: 'image-ref'; path: string }
  | { type: 'image-ref'; url: string }

function recordOf(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  return Object.fromEntries(Object.entries(value))
}

function imageRef(uri: string): CursorQuotaRetryBlock | null {
  if (uri.startsWith('file:')) {
    try {
      return { type: 'image-ref', path: fileURLToPath(uri) }
    } catch {
      return null
    }
  }
  if (uri.startsWith('https://') || uri.startsWith('http://')) {
    return { type: 'image-ref', url: uri }
  }
  return null
}

/** The original prompt, including images. A text-only slice drops the rest of the turn. */
export function cursorQuotaRetryBlocks(prompt: readonly unknown[]): CursorQuotaRetryBlock[] {
  const blocks: CursorQuotaRetryBlock[] = []
  for (const block of prompt) {
    const record = recordOf(block)
    if (!record) {
      continue
    }
    if (record.type === 'text' && typeof record.text === 'string' && record.text.length > 0) {
      blocks.push({ type: 'text', text: record.text })
      continue
    }
    const uri = typeof record.uri === 'string' ? record.uri : null
    const image =
      record.type === 'image' ||
      (record.type === 'resource_link' &&
        typeof record.mimeType === 'string' &&
        record.mimeType.startsWith('image/'))
    if (!image || !uri) {
      continue
    }
    const ref = imageRef(uri)
    if (ref) {
      blocks.push(ref)
    }
  }
  if (blocks.length === 0) {
    return [{ type: 'text', text: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }]
  }
  return blocks
}
