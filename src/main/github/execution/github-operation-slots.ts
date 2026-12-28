const MAX_CONCURRENT = 4

let running = 0

type QueueEntry = {
  signal?: AbortSignal
  start: () => void
  reject: (error: Error) => void
}

type Kind = 'work' | 'refresh'
const queues: Record<Kind, QueueEntry[]> = { work: [], refresh: [] }

function githubOperationAbortError(): Error {
  const error = new Error('GitHub operation aborted')
  error.name = 'AbortError'
  return error
}

export function acquire(signal?: AbortSignal, kind: Kind = 'work'): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(githubOperationAbortError())
  }
  if (running < MAX_CONCURRENT) {
    running += 1
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const queue = queues[kind]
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
    queue.push(entry)
  })
}

export function hasSpareSlot(): boolean {
  return running < MAX_CONCURRENT - 1
}

export function release(): void {
  running -= 1
  const next = queues.work.shift() ?? queues.refresh.shift()
  next?.start()
}
