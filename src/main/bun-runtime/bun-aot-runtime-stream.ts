import { createHash, type Hash } from 'node:crypto'
import { createWriteStream, type WriteStream } from 'node:fs'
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
  throwIfAborted(signal)
  if (ms <= 0) {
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

type StreamOptions = {
  url: string
  tmpPath: string
  signal: AbortSignal
  readIdleTimeoutMs: number
  retryDelayMs?: number
  onProgress: (downloadedBytes: number, totalBytes: number | null) => void
}

/** What the tmp file holds so far; `hash` covers exactly `downloadedBytes`, so a retry can go on from there. */
type PartialDownload = { hash: Hash; downloadedBytes: number; totalBytes: number | null }

export async function streamBinaryWithRetries(
  options: StreamOptions
): Promise<{ downloadedBytes: number; totalBytes: number | null; actualSha: string }> {
  const { signal, retryDelayMs } = options
  const partial: PartialDownload = {
    hash: createHash('sha256'),
    downloadedBytes: 0,
    totalBytes: null
  }
  for (let attempt = 0; attempt < MAX_DOWNLOAD_ATTEMPTS; attempt += 1) {
    throwIfAborted(signal)
    const attemptController = new AbortController()
    const onOuterAbort = (): void => attemptController.abort()
    signal.addEventListener('abort', onOuterAbort, { once: true })
    try {
      await downloadRest(partial, attemptController, options)
      const { downloadedBytes, totalBytes, hash } = partial
      return { downloadedBytes, totalBytes, actualSha: hash.digest('hex') }
    } catch (error: unknown) {
      if (!isRetriableDownloadError(error) || attempt + 1 >= MAX_DOWNLOAD_ATTEMPTS) {
        throw error
      }
      await waitForRetryDelay(retryDelayMs ?? RETRY_BACKOFF_MS[attempt] ?? 3_000, signal)
    } finally {
      signal.removeEventListener('abort', onOuterAbort)
    }
  }
  throw new BunAotDownloadError('network_error', 'Download failed after retries.')
}

function isRetriableDownloadError(error: unknown): boolean {
  return (
    error instanceof BunAotDownloadError &&
    (error.code === 'network_error' ||
      (error.code === 'http_error' && isRetriableHttpStatus(error.httpStatus)))
  )
}

/** One attempt: asks for the bytes `partial` still misses, or for all of them, and writes them. */
async function downloadRest(
  partial: PartialDownload,
  attemptController: AbortController,
  options: StreamOptions
): Promise<void> {
  const { url, tmpPath, signal } = options
  // Verify flushed tmp file matches our incremental hash offset before requesting Range resume.
  if (partial.downloadedBytes > 0) {
    const onDiskSize = await stat(tmpPath).then(
      (info) => info.size,
      () => -1
    )
    if (onDiskSize !== partial.downloadedBytes) {
      startOver(partial)
    }
  }
  const headers: Record<string, string> =
    partial.downloadedBytes > 0 ? { Range: `bytes=${String(partial.downloadedBytes)}-` } : {}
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

  const resumed = resumedRange(response, partial.downloadedBytes)
  if (resumed) {
    partial.totalBytes = resumed.totalBytes ?? partial.totalBytes
  } else {
    startOver(partial)
    partial.totalBytes = positiveOrNull(response.headers.get('content-length'))
    options.onProgress(0, partial.totalBytes)
  }
  const out = createWriteStream(tmpPath, { flags: resumed ? 'a' : 'w' })
  await writeBody(response.body, out, partial, attemptController, options)
}

function startOver(partial: PartialDownload): void {
  partial.downloadedBytes = 0
  partial.hash = createHash('sha256')
}

function positiveOrNull(text: string | null | undefined): number | null {
  const value = Number(text ?? '')
  return Number.isFinite(value) && value > 0 ? value : null
}

/** Set only when the server goes on exactly at `offset`; any other answer carries the whole file. */
function resumedRange(response: Response, offset: number): { totalBytes: number | null } | null {
  const range = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(response.headers.get('content-range') ?? '')
  return offset > 0 && response.status === 206 && range !== null && Number(range[1]) === offset
    ? { totalBytes: positiveOrNull(range[3]) }
    : null
}

async function writeBody(
  body: ReadableStream<Uint8Array>,
  out: WriteStream,
  partial: PartialDownload,
  attemptController: AbortController,
  { signal, readIdleTimeoutMs, onProgress }: StreamOptions
): Promise<void> {
  const streamState: { error: Error | null } = { error: null }
  const streamErrorPromise = new Promise<never>((_, reject) => {
    out.once('error', (err) => {
      streamState.error = err
      reject(new BunAotDownloadError('write_error', err.message))
    })
  })
  streamErrorPromise.catch(() => {})

  const reader = body.getReader()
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
        partial.downloadedBytes += value.byteLength
        partial.hash.update(value)
        if (!out.write(value)) {
          await Promise.race([
            new Promise<void>((resolve) => out.once('drain', resolve)),
            streamErrorPromise
          ])
        }
        onProgress(partial.downloadedBytes, partial.totalBytes)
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
    const { downloadedBytes, totalBytes } = partial
    if (totalBytes !== null && downloadedBytes < totalBytes) {
      throw new BunAotDownloadError(
        'network_error',
        `Download stream ended early (${String(downloadedBytes)} of ${String(totalBytes)} bytes).`
      )
    }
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
}
