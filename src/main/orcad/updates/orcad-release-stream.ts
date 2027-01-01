import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createWriteStream } from 'node:fs'
import type { Writable } from 'node:stream'
import { finished } from 'node:stream/promises'
import { releaseConnectionLost } from './orcad-release-source'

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
  const contentLength = Number(response.headers.get('content-length'))
  const totalBytes = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : null
  const controller = options.downloadController ?? new AbortController()
  const signal = options.signal
    ? AbortSignal.any([options.signal, controller.signal])
    : controller.signal
  if (signal.aborted) {
    await response.body.cancel(signal.reason).catch(() => undefined)
    signal.throwIfAborted()
  }
  const reader = response.body.getReader()
  const hash = createHash('sha256')
  const fileStream = options.fileStream ?? createWriteStream(destinationPath, { mode: 0o600 })
  const outputDone = finished(fileStream, { cleanup: true }).catch((error: unknown) => {
    controller.abort(error)
  })
  let cancelledInput: Promise<void> | undefined
  const onAbort = (): void => {
    cancelledInput = reader.cancel(signal.reason).catch(() => undefined)
    fileStream.destroy()
  }
  signal.addEventListener('abort', onAbort, { once: true })

  const inactivityTimeoutMs = options.inactivityTimeoutMs ?? DOWNLOAD_STALL_TIMEOUT_MS
  const stallTimer =
    inactivityTimeoutMs > 0
      ? setTimeout(() => {
          controller.abort(
            releaseConnectionLost(new Error(`Download stalled for ${inactivityTimeoutMs}ms.`))
          )
        }, inactivityTimeoutMs)
      : undefined
  let receivedBytes = 0
  let lastPercent = -1
  try {
    if (totalBytes && totalBytes > MAX_TARBALL_BYTES) {
      throw new Error(`Release archive exceeds maximum size (${MAX_TARBALL_BYTES} bytes).`)
    }
    for (;;) {
      const { done, value: chunk } = await reader.read().catch((error: unknown) => {
        signal.throwIfAborted()
        throw releaseConnectionLost(error)
      })
      signal.throwIfAborted()
      if (done) {
        break
      }
      stallTimer?.refresh()
      receivedBytes += chunk.byteLength
      if (receivedBytes > MAX_TARBALL_BYTES) {
        throw new Error(`Release archive exceeds maximum size (${MAX_TARBALL_BYTES} bytes).`)
      }
      hash.update(chunk)
      if (!fileStream.write(chunk)) {
        await once(fileStream, 'drain', { signal })
      }
      signal.throwIfAborted()
      if (totalBytes && options.onProgress) {
        const percent = Math.min(100, Math.floor((receivedBytes / totalBytes) * 100))
        if (percent !== lastPercent) {
          lastPercent = percent
          options.onProgress(percent)
        }
      }
    }
    fileStream.end()
    await outputDone
    signal.throwIfAborted()
    return hash.digest('hex')
  } catch (error) {
    controller.abort(error)
    // Join both ends before the caller can remove the staging directory or retry.
    await Promise.all([outputDone, cancelledInput])
    signal.throwIfAborted()
    throw error
  } finally {
    clearTimeout(stallTimer)
    signal.removeEventListener('abort', onAbort)
    reader.releaseLock()
  }
}
