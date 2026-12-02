import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import type { Writable } from 'node:stream'

const MAX_TARBALL_BYTES = 512 * 1024 * 1024
const DOWNLOAD_STALL_TIMEOUT_MS = 60_000

export async function streamAndHashDownload(
  response: Response,
  destinationPath: string,
  options: {
    onProgress?: (percent: number) => void
    inactivityTimeoutMs?: number
    downloadController?: AbortController
    signal?: AbortSignal
    fileStream?: Writable
  } = {}
): Promise<string> {
  if (!response.body) {
    throw new Error('Release download returned an empty body.')
  }
  const contentLength = Number(response.headers.get('content-length') ?? '')
  const totalBytes = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : null
  const hash = createHash('sha256')
  const fileStream: Writable =
    options.fileStream ?? createWriteStream(destinationPath, { mode: 0o600 })
  const stallTimeoutMs = options.inactivityTimeoutMs ?? DOWNLOAD_STALL_TIMEOUT_MS
  const abortController =
    options.downloadController ?? (stallTimeoutMs > 0 ? new AbortController() : null)
  const abortSignal =
    abortController && options.signal
      ? AbortSignal.any([options.signal, abortController.signal])
      : (abortController?.signal ?? options.signal)
  let receivedBytes = 0
  let lastPercent = -1
  let streamError: Error | null = null
  let stallTimer: ReturnType<typeof setTimeout> | null = null

  const onStreamError = (error: Error): void => {
    streamError ??= error
    abortController?.abort(error)
  }
  fileStream.on('error', onStreamError)

  const abortError = (): Error =>
    abortSignal?.reason instanceof Error
      ? abortSignal.reason
      : new Error(String(abortSignal?.reason ?? 'Release download aborted.'))

  const resetStallTimer = (): void => {
    if (stallTimer) {
      clearTimeout(stallTimer)
    }
    if (!abortController || stallTimeoutMs <= 0) {
      return
    }
    stallTimer = setTimeout(() => {
      abortController.abort(new Error(`Release download stalled for ${stallTimeoutMs}ms.`))
    }, stallTimeoutMs)
  }

  const throwIfFailed = (): void => {
    if (streamError) {
      throw streamError
    }
    if (abortSignal?.aborted) {
      throw abortError()
    }
  }

  const waitForDrain = (): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      if (streamError) {
        reject(streamError)
        return
      }
      if (abortSignal?.aborted) {
        reject(abortError())
        return
      }
      const cleanup = (): void => {
        fileStream.off('drain', onDrain)
        fileStream.off('error', onDrainError)
        abortSignal?.removeEventListener('abort', onAbort)
      }
      const onDrain = (): void => {
        cleanup()
        resolve()
      }
      const onDrainError = (error: Error): void => {
        cleanup()
        reject(error)
      }
      const onAbort = (): void => {
        cleanup()
        reject(abortError())
      }
      fileStream.once('drain', onDrain)
      fileStream.once('error', onDrainError)
      abortSignal?.addEventListener('abort', onAbort, { once: true })
    })

  const reader = response.body.getReader()
  const onReadAbort = (): void => {
    void reader.cancel(abortError()).catch(() => undefined)
  }
  abortSignal?.addEventListener('abort', onReadAbort, { once: true })
  if (abortSignal?.aborted) {
    onReadAbort()
  }
  try {
    resetStallTimer()
    for (;;) {
      throwIfFailed()
      const { done, value: rawChunk } = await reader.read()
      throwIfFailed()
      if (done) {
        break
      }
      resetStallTimer()
      const chunk = Buffer.from(rawChunk)
      receivedBytes += chunk.byteLength
      if (receivedBytes > MAX_TARBALL_BYTES) {
        throw new Error(`Release archive exceeds maximum size (${MAX_TARBALL_BYTES} bytes).`)
      }
      hash.update(chunk)
      if (!fileStream.write(chunk)) {
        await waitForDrain()
      }
      throwIfFailed()
      if (totalBytes && options.onProgress) {
        const percent = Math.min(100, Math.floor((receivedBytes / totalBytes) * 100))
        if (percent !== lastPercent) {
          lastPercent = percent
          options.onProgress(percent)
        }
      }
    }
    throwIfFailed()
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const settle = (error?: Error | null): void => {
        if (settled) {
          return
        }
        settled = true
        fileStream.off('error', onEndError)
        abortSignal?.removeEventListener('abort', onAbort)
        return error ? reject(error) : resolve()
      }
      const onEndError = (error: Error): void => settle(error)
      const onAbort = (): void => settle(abortError())
      fileStream.once('error', onEndError)
      abortSignal?.addEventListener('abort', onAbort, { once: true })
      fileStream.end((error?: Error | null) => settle(error ?? streamError))
    })
  } catch (error) {
    const failure = streamError ?? error
    abortController?.abort(failure)
    await reader.cancel(failure).catch(() => undefined)
    // Absorb any late async open/close error emitted after destroy.
    fileStream.on('error', () => undefined)
    fileStream.destroy()
    throw failure
  } finally {
    abortSignal?.removeEventListener('abort', onReadAbort)
    reader.releaseLock()
    if (stallTimer) {
      clearTimeout(stallTimer)
    }
    fileStream.off('error', onStreamError)
  }
  return hash.digest('hex')
}
