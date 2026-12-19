// Pure JSON/binary response parsing helpers for Feishu/Lark Open API transport.
import {
  readFetchResponseBytesWithinLimit,
  readFetchResponseTextWithinLimit
} from '../../shared/network/fetch-response-body'

const ERROR_BODY_LIMIT = 64 * 1024

export type LarkRawRecord = Record<string, unknown>
export type LarkChatActor = { openId: string; name: string; isBot: boolean; appId?: string }
export type LarkMessageResult = {
  messageId: string
  threadId?: string
  rootId?: string
  chatId?: string
}
export type LarkPageResult<T> = { items: T[]; hasMore: boolean; pageToken?: string }

export function parseLarkMessageResult(data: LarkRawRecord | null): LarkMessageResult {
  return {
    messageId: asLarkString(data?.message_id) ?? '',
    threadId: asLarkString(data?.thread_id),
    rootId: asLarkString(data?.root_id),
    chatId: asLarkString(data?.chat_id)
  }
}

export function mapLarkPageItems<T>(
  data: LarkRawRecord | null,
  mapItem: (rec: LarkRawRecord) => T | null
): LarkPageResult<T> {
  const items: T[] = []
  for (const raw of Array.isArray(data?.items) ? data.items : []) {
    const rec = asLarkRecord(raw)
    const mapped = rec ? mapItem(rec) : null
    if (mapped) {
      items.push(mapped)
    }
  }
  return { items, hasMore: data?.has_more === true, pageToken: asLarkString(data?.page_token) }
}

export function asLarkRecord(value: unknown): LarkRawRecord | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrowed to non-null plain object above.
      (value as LarkRawRecord)
    : null
}

export const asLarkString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined

export const asLarkNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

export function parseResetSeconds(headers: Headers): number | null {
  const raw = headers.get('x-ogw-ratelimit-reset') ?? headers.get('retry-after')
  const parsed = raw ? Number(raw) : Number.NaN
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

export function tryParseRecord(text: string): LarkRawRecord | null {
  try {
    return asLarkRecord(JSON.parse(text))
  } catch {
    return null
  }
}

export async function readLarkBinaryResponse(
  response: Response,
  maxBytes: number
): Promise<
  { ok: true; bytes: Buffer; contentType?: string } | { ok: false; error: LarkRawRecord | null }
> {
  if (!response.ok) {
    const body = await readFetchResponseTextWithinLimit(response, ERROR_BODY_LIMIT).catch(() => '')
    return { ok: false, error: tryParseRecord(body) }
  }
  const contentType = response.headers.get('content-type') ?? undefined
  const data = await readFetchResponseBytesWithinLimit(response, maxBytes)
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  // Lark's resource endpoint can return HTTP 200 with a JSON error envelope instead of bytes.
  if (
    contentType?.includes('application/json') &&
    !response.headers.has('content-disposition') &&
    bytes.length <= ERROR_BODY_LIMIT
  ) {
    const parsed = tryParseRecord(bytes.toString('utf-8'))
    if (asLarkNumber(parsed?.code) && asLarkString(parsed?.msg)) {
      return { ok: false, error: parsed }
    }
  }
  return { ok: true, bytes, contentType }
}

/** Parses `users[]` and `bots[]` from Feishu's `GET /im/v1/chats/:chat_id/members/list` payload. */
export function parseLarkChatActorsPage(data: LarkRawRecord | null): {
  items: LarkChatActor[]
  hasMore: boolean
  pageToken?: string
  truncated?: boolean
} {
  const byId = new Map<string, LarkChatActor>()
  for (const raw of Array.isArray(data?.users) ? data.users : []) {
    const rec = asLarkRecord(raw)
    const openId = asLarkString(rec?.member_id)
    if (openId) {
      byId.set(openId, { openId, name: asLarkString(rec?.name) ?? '', isBot: false })
    }
  }
  for (const raw of Array.isArray(data?.bots) ? data.bots : []) {
    const rec = asLarkRecord(raw)
    const openId = asLarkString(rec?.member_id)
    if (openId) {
      const appId = asLarkString(rec?.app_id)
      byId.set(openId, {
        openId,
        name: asLarkString(rec?.name) ?? '',
        isBot: true,
        ...(appId ? { appId } : {})
      })
    }
  }
  const truncated = Array.isArray(data?.truncations) && data.truncations.length > 0
  return {
    items: [...byId.values()],
    hasMore: data?.has_more === true,
    pageToken: asLarkString(data?.page_token),
    ...(truncated ? { truncated: true } : {})
  }
}
