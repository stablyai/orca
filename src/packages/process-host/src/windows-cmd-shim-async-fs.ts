import { constants } from 'node:fs'
import { open } from 'node:fs/promises'

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The shim lookup was aborted', 'AbortError')
}

export function raceShimAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return promise
  }
  if (signal.aborted) {
    void promise.catch(() => {})
    return Promise.reject(abortReason(signal))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(abortReason(signal))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

export async function readBoundedShimAsync(
  path: string,
  maxBytes: number,
  signal?: AbortSignal
): Promise<string | null> {
  signal?.throwIfAborted()
  // Nonblocking open fences replacement with a FIFO on POSIX.
  const flags = constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NONBLOCK)
  const handle = await open(path, flags)
  try {
    signal?.throwIfAborted()
    const stats = await handle.stat()
    if (!stats.isFile() || stats.size > maxBytes) {
      return null
    }
    // Read up to maxBytes + 1 so concurrent growth cannot cause an unbounded allocation.
    const buffer = Buffer.allocUnsafe(maxBytes + 1)
    let offset = 0
    while (offset < buffer.length) {
      signal?.throwIfAborted()
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
      if (bytesRead === 0) {
        return buffer.subarray(0, offset).toString('utf8')
      }
      offset += bytesRead
    }
    return null
  } finally {
    await handle.close().catch(() => {})
  }
}
