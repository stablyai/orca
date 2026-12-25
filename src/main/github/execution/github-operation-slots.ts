const MAX_CONCURRENT = 4

let running = 0

type QueueEntry = {
  signal?: AbortSignal
  start: () => void
  reject: (error: Error) => void
}

const queue: QueueEntry[] = []

function githubOperationAbortError(): Error {
  const error = new Error('GitHub operation aborted')
  error.name = 'AbortError'
  return error
}

/** `next` goes ahead of queued work: for one short read someone is waiting on, not for polling. */
export function acquire(signal?: AbortSignal, { next = false } = {}): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(githubOperationAbortError())
  }
  if (running < MAX_CONCURRENT) {
    running += 1
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const entry: QueueEntry = {
      signal,
      reject,
      start: () => {
        signal?.removeEventListener('abort', onAbort)
        running += 1
        resolve()
      }
    }
    const onAbort = (): void => {
      const index = queue.indexOf(entry)
      if (index === -1) {
        return
      }
      queue.splice(index, 1)
      reject(githubOperationAbortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    if (next) {
      queue.unshift(entry)
    } else {
      queue.push(entry)
    }
  })
}

export function release(): void {
  running -= 1
  const next = queue.shift()
  next?.start()
}
