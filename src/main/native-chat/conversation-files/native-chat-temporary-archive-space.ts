import { statfs } from 'node:fs/promises'

export async function withTemporaryArchiveSpace<T>(
  path: string,
  reserve: number,
  stopped: () => boolean,
  operation: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController()
  let finished = false
  let delay = 250
  let previousFree: number | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: Promise<void> = Promise.resolve()
  const check = async () => {
    if (stopped()) {
      controller.abort(new Error('Temporary archive was stopped'))
    }
    const disk = await statfs(path)
    const free = disk.bavail * disk.bsize
    delay = previousFree !== null && free >= previousFree ? Math.min(2_000, delay * 2) : 250
    previousFree = free
    if (reserve > 0 && free < reserve + 2 * 1024 ** 3) {
      controller.abort(new Error('Disk reserve reached during Git archive verification'))
    }
    controller.signal.throwIfAborted()
  }
  await check()
  const arm = () => {
    if (finished || controller.signal.aborted) {
      return
    }
    timer = setTimeout(() => {
      pending = check()
        .catch((error: unknown) => controller.abort(error))
        .finally(arm)
    }, delay)
    timer.unref?.()
  }
  arm()
  try {
    const result = await operation(controller.signal)
    await check()
    return result
  } finally {
    finished = true
    clearTimeout(timer)
    await pending
  }
}
