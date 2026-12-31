import { createHash, type Hash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { cloudSessionFetch } from '../network/main-session-fetch'

export type BunAotDownloadErrorCode =
  | 'aborted'
  | 'http_error'
  | 'checksum_missing'
  | 'checksum_invalid'
  | 'checksum_mismatch'
  | 'write_error'
  | 'noexec_filesystem'
  | 'network_error'
  | 'no_space'
  | 'too_large'
  | 'unpack_failed'
  | 'signature_invalid'
  | 'signature_timeout'
  | 'self_check_failed'
  | 'self_check_timeout'

export class BunAotDownloadError extends Error {
  readonly code: BunAotDownloadErrorCode
  readonly httpStatus?: number

  constructor(code: BunAotDownloadErrorCode, message: string, httpStatus?: number) {
    super(message)
    this.name = 'BunAotDownloadError'
    this.code = code
    this.httpStatus = httpStatus
  }
}

export const MAX_DOWNLOAD_ATTEMPTS = 3
export const DEFAULT_READ_IDLE_TIMEOUT_MS = 45_000
export const RETRY_BACKOFF_MS = [1_000, 3_000] as const

export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new BunAotDownloadError('aborted', 'Download cancelled.')
  }
}

export function isRetriableHttpStatus(status?: number): boolean {
  return status === undefined || status === 429 || status >= 500
}

export async function waitForRetryDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) {
    throwIfAborted(signal)
    return
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new BunAotDownloadError('aborted', 'Download cancelled.'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function readChunkWithIdleTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  streamErrorPromise: Promise<never>,
  timeoutMs: number,
  onTimeout: () => void
): Promise<ReadableStreamReadResult<Uint8Array>> {
  let timer: ReturnType<typeof setTimeout> | null = null
  const idlePromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout()
      reject(new BunAotDownloadError('network_error', 'Download stalled waiting for data.'))
    }, timeoutMs)
  })
  idlePromise.catch(() => {})
  try {
    return await Promise.race([reader.read(), streamErrorPromise, idlePromise])
  } finally {
    if (timer !== null) {
      clearTimeout(timer)
    }
  }
}

export async function streamBinaryWithRetries(options: {
  url: string
  tmpPath: string
  signal: AbortSignal
  readIdleTimeoutMs: number
  retryDelayMs?: number
  onProgress: (downloadedBytes: number, totalBytes: number | null) => void
}): Promise<{ downloadedBytes: number; totalBytes: number | null; actualSha: string }> {
  const { url, tmpPath, signal, readIdleTimeoutMs, retryDelayMs, onProgress } = options
  let hash: Hash = createHash('sha256')
  let downloadedBytes = 0
  let totalBytes: number | null = null

  for (let attempt = 0; attempt < MAX_DOWNLOAD_ATTEMPTS; attempt += 1) {
    throwIfAborted(signal)
    const attemptController = new AbortController()
    const onOuterAbort = (): void => attemptController.abort()
    signal.addEventListener('abort', onOuterAbort, { once: true })
    try {
      // Verify flushed tmp file matches our incremental hash offset before requesting Range resume.
      if (downloadedBytes > 0) {
        const onDiskSize = await stat(tmpPath).then(
          (info) => info.size,
          () => -1
        )
        if (onDiskSize !== downloadedBytes) {
          downloadedBytes = 0
          hash = createHash('sha256')
        }
      }
      const headers: Record<string, string> =
        downloadedBytes > 0 ? { Range: `bytes=${String(downloadedBytes)}-` } : {}
      let response: Response
      try {
        response = await cloudSessionFetch(url, {
          signal: attemptController.signal,
          redirect: 'follow',
          headers
        })
      } catch (error: unknown) {
        throwIfAborted(signal)
        throw new BunAotDownloadError(
          'network_error',
          error instanceof Error ? error.message : 'Network error downloading runtime.'
        )
      }
      if (!response.ok || !response.body) {
        throw new BunAotDownloadError(
          'http_error',
          response.status === 404
            ? 'Bun AOT runtime binary is not available for this Orca release and platform (HTTP 404). Update to the latest release or continue using the standard runtime.'
            : `HTTP ${String(response.status)} downloading Bun AOT runtime.`,
          response.status
        )
      }

      const rangeHeader = response.headers.get('content-range') ?? ''
      const rangeMatch = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(rangeHeader)
      const resuming =
        downloadedBytes > 0 &&
        response.status === 206 &&
        rangeMatch !== null &&
        Number(rangeMatch[1]) === downloadedBytes
      if (resuming) {
        const rangeTotal = rangeMatch[3] === '*' ? null : Number(rangeMatch[3])
        if (rangeTotal !== null && Number.isFinite(rangeTotal) && rangeTotal > 0) {
          totalBytes = rangeTotal
        }
      } else {
        downloadedBytes = 0
        hash = createHash('sha256')
        const contentLength = Number(response.headers.get('content-length') ?? '')
        totalBytes = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : null
        onProgress(0, totalBytes)
      }

      const out = createWriteStream(tmpPath, { flags: resuming ? 'a' : 'w' })
      const streamState: { error: Error | null } = { error: null }
      const streamErrorPromise = new Promise<never>((_, reject) => {
        out.once('error', (err) => {
          streamState.error = err
          reject(new BunAotDownloadError('write_error', err.message))
        })
      })
      streamErrorPromise.catch(() => {})

      const reader = response.body.getReader()
      try {
        while (true) {
          const { done, value } = await readChunkWithIdleTimeout(
            reader,
            streamErrorPromise,
            readIdleTimeoutMs,
            () => attemptController.abort()
          )
          if (done) {
            break
          }
          throwIfAborted(signal)
          if (streamState.error) {
            throw new BunAotDownloadError('write_error', streamState.error.message)
          }
          if (value && value.byteLength > 0) {
            downloadedBytes += value.byteLength
            hash.update(value)
            if (!out.write(value)) {
              await Promise.race([
                new Promise<void>((resolve) => out.once('drain', resolve)),
                streamErrorPromise
              ])
            }
            onProgress(downloadedBytes, totalBytes)
          }
        }
        await Promise.race([
          new Promise<void>((resolve, reject) => {
            out.end((err?: Error | null) =>
              err ? reject(new BunAotDownloadError('write_error', err.message)) : resolve()
            )
          }),
          streamErrorPromise
        ])
        if (totalBytes !== null && downloadedBytes < totalBytes) {
          throw new BunAotDownloadError(
            'network_error',
            `Download stream ended early (${String(downloadedBytes)} of ${String(totalBytes)} bytes).`
          )
        }
        return { downloadedBytes, totalBytes, actualSha: hash.digest('hex') }
      } catch (error: unknown) {
        if (streamState.error) {
          out.destroy()
          throw new BunAotDownloadError('write_error', streamState.error.message)
        }
        // Flush written bytes cleanly so a Range retry can safely resume from downloadedBytes.
        await new Promise<void>((resolve) => {
          out.end(() => resolve())
        }).catch(() => out.destroy())
        throwIfAborted(signal)
        if (error instanceof BunAotDownloadError) {
          throw error
        }
        throw new BunAotDownloadError(
          'network_error',
          error instanceof Error ? error.message : 'Network error reading runtime stream.'
        )
      }
    } catch (error: unknown) {
      const retriable =
        error instanceof BunAotDownloadError &&
        (error.code === 'network_error' ||
          (error.code === 'http_error' && isRetriableHttpStatus(error.httpStatus)))
      if (!retriable || attempt + 1 >= MAX_DOWNLOAD_ATTEMPTS) {
        throw error
      }
      const delayMs = retryDelayMs ?? RETRY_BACKOFF_MS[attempt] ?? 3_000
      await waitForRetryDelay(delayMs, signal)
    } finally {
      signal.removeEventListener('abort', onOuterAbort)
    }
  }
  throw new BunAotDownloadError('network_error', 'Download failed after retries.')
}
