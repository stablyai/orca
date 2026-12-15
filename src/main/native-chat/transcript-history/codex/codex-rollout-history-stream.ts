import { open, type FileHandle } from 'node:fs/promises'
import { finished } from 'node:stream/promises'
import { createZstdDecompress } from 'node:zlib'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'

export const CODEX_ROLLOUT_MAX_BYTES_ERROR = 'codex-rollout-max-bytes'

/** Bookmarks count decoded JSONL bytes, including newlines, never compressed file bytes. */
export async function* readCodexRolloutBytes(
  path: string,
  end?: number,
  options?: { signal?: AbortSignal; maxBytes?: number }
): AsyncGenerator<Buffer> {
  const signal = options?.signal
  const maxBytes = options?.maxBytes
  signal?.throwIfAborted()
  const opening = open(path, 'r')
  let handle: FileHandle
  try {
    handle = signal ? await waitForPromiseWithSignal(opening, signal) : await opening
  } catch (error) {
    void opening.then(
      (opened) => opened.close().catch(() => {}),
      () => {}
    )
    throw error
  }
  const decoder = path.endsWith('.zst') ? createZstdDecompress() : undefined
  const file = handle.createReadStream({ autoClose: true })
  const onAbort = () => {
    const reason =
      signal?.reason instanceof Error
        ? signal.reason
        : new Error(String(signal?.reason ?? 'aborted'))
    decoder?.destroy(reason)
    file.destroy(reason)
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  if (signal?.aborted) {
    onAbort()
  }
  try {
    if (decoder) {
      file.on('error', (error) => decoder.destroy(error))
      file.pipe(decoder)
    }
    let remaining = end ?? Infinity
    let emitted = 0
    for await (const chunk of decoder ?? file) {
      signal?.throwIfAborted()
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      const prefix = buffer.subarray(0, Math.min(buffer.length, remaining))
      if (prefix.length) {
        if (maxBytes !== undefined && emitted + prefix.length > maxBytes) {
          throw new Error(CODEX_ROLLOUT_MAX_BYTES_ERROR)
        }
        emitted += prefix.length
        yield prefix
      }
      remaining -= prefix.length
      if (remaining === 0) {
        break
      }
    }
    signal?.throwIfAborted()
  } finally {
    signal?.removeEventListener('abort', onAbort)
    decoder?.destroy()
    file.destroy()
    await Promise.allSettled([
      finished(file, { cleanup: true }),
      ...(decoder ? [finished(decoder, { cleanup: true })] : []),
      handle.close()
    ])
  }
}
