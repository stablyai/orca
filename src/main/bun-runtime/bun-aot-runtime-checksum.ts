import { cloudSessionFetch } from '../network/main-session-fetch'
import {
  BunAotDownloadError,
  isRetriableHttpStatus,
  RETRY_BACKOFF_MS,
  throwIfAborted,
  waitForRetryDelay
} from './bun-aot-runtime-stream'

export async function fetchRequiredSha256(
  url: string,
  signal: AbortSignal,
  retryDelayMs?: number
): Promise<string> {
  return parseSha256Line(await fetchChecksumText(url, signal, retryDelayMs))
}

export function parseSha256Line(line: string): string {
  const match = /^([a-fA-F0-9]{64})(?:\s|$)/.exec(line)
  if (!match) {
    throw new BunAotDownloadError('checksum_invalid', 'Invalid SHA-256 checksum format.')
  }
  return match[1].toLowerCase()
}

export async function fetchChecksumText(
  url: string,
  signal: AbortSignal,
  retryDelayMs?: number
): Promise<string> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    throwIfAborted(signal)
    try {
      let res: Response
      try {
        res = await cloudSessionFetch(url, { signal, redirect: 'follow' })
      } catch (error: unknown) {
        throwIfAborted(signal)
        throw new BunAotDownloadError(
          'checksum_missing',
          error instanceof Error
            ? `Checksum unavailable: ${error.message}`
            : 'Checksum unavailable.'
        )
      }
      throwIfAborted(signal)
      if (!res.ok) {
        throw new BunAotDownloadError(
          'checksum_missing',
          `Checksum unavailable (HTTP ${String(res.status)}).`,
          res.status
        )
      }
      const text = (await res.text()).trim()
      throwIfAborted(signal)
      return text
    } catch (error: unknown) {
      const retriable =
        attempt === 0 &&
        error instanceof BunAotDownloadError &&
        error.code === 'checksum_missing' &&
        isRetriableHttpStatus(error.httpStatus)
      if (!retriable) {
        throw error
      }
      await waitForRetryDelay(retryDelayMs ?? RETRY_BACKOFF_MS[0], signal)
    }
  }
  throw new BunAotDownloadError('checksum_missing', 'Checksum unavailable.')
}
