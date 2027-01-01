import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { ThreadState } from '../../../../src/shared/threads/thread-wire'

type CountedThread = Pick<ThreadState, 'id' | 'snoozedForMs' | 'snoozedUntil'>

const KEPT = 1_000
// A longer timer overflows and fires at once.
const LONGEST_TIMER_MS = 24 * 60 * 60_000

// By snooze, on this phone's clock. The computer counts down only in the reply that brought the row and
// may send that count again later, so the first one seen of a snooze holds. One over as it came is due at once.
const deadlines = new Map<string, number>()
const listeners = new Set<() => void>()

const snoozeKey = (hostId: string, exec: ExecutionHostId | undefined, thread: CountedThread) =>
  JSON.stringify([hostId, exec ?? '', thread.id, thread.snoozedUntil])

/** Starts the count of each snooze as its reply lands. */
export function noteThreadSnoozes(
  hostId: string,
  exec: ExecutionHostId | undefined,
  threads: Iterable<CountedThread>
): void {
  let noted = false
  for (const thread of threads) {
    if (thread.snoozedForMs === undefined) {
      continue
    }
    const key = snoozeKey(hostId, exec, thread)
    if (!deadlines.has(key)) {
      deadlines.set(key, Date.now() + thread.snoozedForMs)
      noted = true
    }
  }
  if (deadlines.size > KEPT) {
    for (const [key, until] of deadlines) {
      // One just past may still be listed as snoozed, and would start over.
      if (until < Date.now() - LONGEST_TIMER_MS) {
        deadlines.delete(key)
      }
    }
  }
  if (noted) {
    listeners.forEach((listener) => listener())
  }
}

export function noteRowSnoozes(
  hostId: string,
  exec: ExecutionHostId | undefined,
  rows: readonly { agents?: readonly { thread?: CountedThread }[] }[]
): void {
  noteThreadSnoozes(
    hostId,
    exec,
    rows.flatMap(({ agents }) =>
      Array.isArray(agents) ? agents.flatMap(({ thread }) => (thread ? [thread] : [])) : []
    )
  )
}

export function threadSnoozeDeadline(
  hostId: string,
  exec: ExecutionHostId | undefined,
  thread: CountedThread
): number | undefined {
  return thread.snoozedForMs === undefined || thread.snoozedForMs <= 0
    ? thread.snoozedForMs
    : deadlines.get(snoozeKey(hostId, exec, thread))
}

/** When the next snooze ends after `now`. */
function nextThreadWake(now: number): number | undefined {
  let next: number | undefined
  for (const until of deadlines.values()) {
    if (until > now && (next === undefined || until < next)) {
      next = until
    }
  }
  return next
}

/** Calls back as each snooze ends, those noted later included, until stopped. */
export function watchThreadWakes(onWake: (now: number) => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let due: number | undefined
  const arm = () => {
    clearTimeout(timer)
    const now = Date.now()
    // Also when a new snooze comes in just before this one's timer runs.
    if (due !== undefined && due <= now) {
      onWake(now)
    }
    due = nextThreadWake(now)
    if (due !== undefined) {
      timer = setTimeout(arm, Math.min(due - now, LONGEST_TIMER_MS))
    }
  }
  arm()
  listeners.add(arm)
  return () => {
    clearTimeout(timer)
    listeners.delete(arm)
  }
}
