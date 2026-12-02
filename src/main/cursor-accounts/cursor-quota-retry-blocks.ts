import { randomBytes } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isAgentInlineImageMimeType } from '../../shared/native-chat/input/composer/agent-inline-image-types'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'

export type CursorQuotaRetryBlock =
  | { type: 'text'; text: string }
  | { type: 'image-ref'; path: string }
  | { type: 'image-ref'; url: string }

const INLINE_IMAGE_MAX_BYTES = 20 * 1024 * 1024
const INLINE_IMAGE_EXTENSION: Record<string, string> = {
  'image/gif': 'gif',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp'
}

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

/** A data URL is dropped before the agent sees it, so the bytes go to a private file. */
async function inlineImage(mimeType: string, data: string): Promise<CursorQuotaRetryBlock | null> {
  const extension = INLINE_IMAGE_EXTENSION[mimeType]
  if (
    !extension ||
    !isAgentInlineImageMimeType(mimeType) ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(data) ||
    data.length % 4 !== 0
  ) {
    return null
  }
  const bytes = Buffer.from(data, 'base64')
  if (bytes.length === 0 || bytes.length > INLINE_IMAGE_MAX_BYTES) {
    return null
  }
  const dir = join(tmpdir(), 'orca-cursor-quota-retry')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, `${randomBytes(8).toString('hex')}.${extension}`)
  await writeFile(path, bytes, { mode: 0o600 })
  return { type: 'image-ref', path }
}

/** The original prompt, including images. A text-only slice drops the rest of the turn. */
export async function cursorQuotaRetryBlocks(
  prompt: readonly unknown[]
): Promise<CursorQuotaRetryBlock[]> {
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
    const linked = image && uri ? imageRef(uri) : null
    if (linked) {
      blocks.push(linked)
      continue
    }
    if (
      record.type === 'image' &&
      typeof record.mimeType === 'string' &&
      typeof record.data === 'string'
    ) {
      const inline = await inlineImage(record.mimeType, record.data)
      if (inline) {
        blocks.push(inline)
      }
    }
  }
  if (blocks.length === 0) {
    return [{ type: 'text', text: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }]
  }
  return blocks
}
