import { open } from 'node:fs/promises'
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
  const handle = await waitForPromiseWithSignal(opening, signal).catch((error: unknown) => {
    void opening.then((h) => h.close()).catch(() => {})
    throw error
  })
  const decoder = path.endsWith('.zst') ? createZstdDecompress() : undefined
  const file = handle.createReadStream({
    autoClose: true,
    signal,
    end: !decoder && end ? end - 1 : undefined
  })
  try {
    if (decoder) {
      file.on('error', (error) => decoder.destroy(error))
      file.pipe(decoder)
    }
    let remaining = end ?? Infinity
    let emitted = 0
    const chunks = (decoder ?? file)[Symbol.asyncIterator]()
    for (;;) {
      const { done, value: chunk } = await waitForPromiseWithSignal(chunks.next(), signal)
      if (done) {
        break
      }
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
    decoder?.destroy()
    file.destroy()
    await waitForPromiseWithSignal(
      Promise.allSettled([
        finished(file, { cleanup: true }),
        ...(decoder ? [finished(decoder, { cleanup: true })] : [])
      ]),
      signal
    )
  }
}
