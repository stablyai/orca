import {
  readFetchResponseBytesWithinLimit,
  readFetchResponseTextWithinLimit
} from '../../shared/network/fetch-response-body'
import { MAX_INBOUND_FILE_BYTES } from '../external-conversations/connector-file-limits'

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

const ERROR_BODY_LIMIT = 64 * 1024

export async function readLarkResource(response: Response) {
  if (response.status !== 200) {
    const body = await readFetchResponseTextWithinLimit(response, ERROR_BODY_LIMIT).catch(() => '')
    return { error: tryParseRecord(body) }
  }
  const contentType = response.headers.get('content-type') ?? undefined
  const data = await readFetchResponseBytesWithinLimit(response, MAX_INBOUND_FILE_BYTES)
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  if (
    contentType?.includes('application/json') &&
    !response.headers.has('content-disposition') &&
    bytes.length <= ERROR_BODY_LIMIT
  ) {
    const error = tryParseRecord(bytes.toString('utf8'))
    if (asLarkNumber(error?.code) && asLarkString(error?.msg)) {
      return { error }
    }
  }
  return { bytes, contentType }
}
