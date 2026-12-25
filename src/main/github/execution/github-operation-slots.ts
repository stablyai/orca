const MAX_CONCURRENT = 4

let running = 0

/** An open `card` goes ahead of queued `refresh` reads only; everything else keeps arrival order. */
type GitHubOperationKind = 'work' | 'refresh' | 'card'

type QueueEntry = {
  kind: GitHubOperationKind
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

export function acquire(signal?: AbortSignal, kind: GitHubOperationKind = 'work'): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(githubOperationAbortError())
  }
  if (running < MAX_CONCURRENT) {
    running += 1
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const entry: QueueEntry = {
      kind,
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
    const index =
      kind === 'card'
        ? queue.findLastIndex((queued) => queued.kind !== 'refresh') + 1
        : queue.length
    queue.splice(index, 0, entry)
  })
}

/** For work nobody has asked for yet: never queues, and never takes the last free slot. */
export function tryAcquireSpare(): boolean {
  if (running >= MAX_CONCURRENT - 1) {
    return false
  }
  running += 1
  return true
}

export function release(): void {
  running -= 1
  const next = queue.shift()
  next?.start()
}
