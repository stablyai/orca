import { AsyncLocalStorage } from 'node:async_hooks'

const MAX_CONCURRENT = 4
// Grouped background reads leave one slot for the user.
const MAX_CONCURRENT_WITH_GROUP = MAX_CONCURRENT - 1

let running = 0

type QueueEntry = {
  signal?: AbortSignal
  start: () => void
  reject: (error: Error) => void
}

// `answered` is a group member with its shared answer: showing it beats starting another lookup.
const queues: Record<'work' | 'refresh' | 'answered' | 'group', QueueEntry[]> = {
  work: [],
  refresh: [],
  answered: [],
  group: []
}
const groupSlots = new AsyncLocalStorage<{ held: boolean }>()

function githubOperationAbortError(): Error {
  const error = new Error('GitHub operation aborted')
  error.name = 'AbortError'
  return error
}

export function acquire(signal?: AbortSignal, kind: keyof typeof queues = 'work'): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(githubOperationAbortError())
  }
  if (
    running < (kind === 'group' || kind === 'answered' ? MAX_CONCURRENT_WITH_GROUP : MAX_CONCURRENT)
  ) {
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
  const next =
    queues.work.shift() ??
    queues.refresh.shift() ??
    (running < MAX_CONCURRENT_WITH_GROUP
      ? (queues.answered.shift() ?? queues.group.shift())
      : undefined)
  next?.start()
}

/** Holds a slot for `run`. A group member gives it up in `outsideGroupSlot`. */
export async function withOperationSlot<T>(
  kind: keyof typeof queues,
  run: () => Promise<T>
): Promise<T> {
  await acquire(undefined, kind)
  if (kind !== 'group') {
    return groupSlots.exit(run).finally(release)
  }
  const slot = { held: true }
  return groupSlots.run(slot, run).finally(() => {
    // Timers started by `run` keep this context, so it must not claim a slot afterwards.
    if (slot.held) {
      slot.held = false
      release()
    }
  })
}

/** Frees a group member's slot while it only waits for the group's shared answer. */
export async function outsideGroupSlot<T>(wait: () => Promise<T>): Promise<T> {
  const slot = groupSlots.getStore()
  if (!slot?.held) {
    return wait()
  }
  slot.held = false
  release()
  try {
    return await wait()
  } finally {
    await acquire(undefined, 'answered')
    slot.held = true
  }
}
