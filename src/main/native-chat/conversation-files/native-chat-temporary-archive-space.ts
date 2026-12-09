import { statfs } from 'node:fs/promises'

export async function withTemporaryArchiveSpace<T>(
  path: string,
  reserve: number,
  stopped: () => boolean,
  operation: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController()
  let polling = false
  let pending: Promise<void> = Promise.resolve()
  const check = async () => {
    if (stopped()) {
      controller.abort(new Error('Temporary archive was stopped'))
    }
    const disk = await statfs(path)
    if (reserve > 0 && disk.bavail * disk.bsize < reserve + 2 * 1024 ** 3) {
      controller.abort(new Error('Disk reserve reached during Git archive verification'))
    }
    controller.signal.throwIfAborted()
  }
  await check()
  const timer = setInterval(() => {
    if (polling) {
      return
    }
    polling = true
    pending = check()
      .catch((error: unknown) => {
        controller.abort(error)
      })
      .finally(() => {
        polling = false
      })
  }, 500)
  timer.unref?.()
  try {
    const result = await operation(controller.signal)
    await check()
    return result
  } finally {
    clearInterval(timer)
    await pending
  }
}
