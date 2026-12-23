// Pure JSON/binary response parsing helpers for Feishu/Lark Open API transport.
import {
  readFetchResponseBytesWithinLimit,
  readFetchResponseTextWithinLimit
} from '../../shared/network/fetch-response-body'

const ERROR_BODY_LIMIT = 64 * 1024

export type LarkRawRecord = Record<string, unknown>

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

/** The `msg` of a failed response that had no body at all. */
export const LARK_EMPTY_RESPONSE = 'empty response'

export async function readLarkJson(response: Response): Promise<LarkRawRecord | null> {
  const text = await response.text()
  return text || response.ok ? tryParseRecord(text) : { msg: LARK_EMPTY_RESPONSE }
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
