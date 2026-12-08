import { OrchestrationError } from '../orchestration-error'

// Starts waiting for room in a full pool or on hosts with no room. In process only: a start is never replayed for its
// caller; a coordinator restart ends the wait and the caller's retry places it again.

const wakers = new Set<() => void>()

/** A start began waiting for room (queued) or was refused for good (blocked); `pool` is ROOM_WAIT
 *  for hosts without room, and null when the refusal was not about room. */
export type PlacementWaitNote = {
  kind: 'queued' | 'blocked'
  pool: string | null
  reason: string
}
const waitObservers = new Set<(note: PlacementWaitNote) => void>()

export function onPlacementWait(observer: (note: PlacementWaitNote) => void): () => void {
  waitObservers.add(observer)
  return () => waitObservers.delete(observer)
}

function notePlacementWait(note: PlacementWaitNote): void {
  for (const observer of waitObservers) {
    try {
      observer(note)
    } catch (error) {
      console.warn('[orchestration] a placement wait observer failed', error)
    }
  }
}

function isPlacementRefusal(error: unknown): error is OrchestrationError {
  return error instanceof OrchestrationError && error.code === 'placement_refused'
}

async function noteRefusal<T>(attempt: () => Promise<T>): Promise<T> {
  try {
    return await attempt()
  } catch (error) {
    if (isPlacementRefusal(error)) {
      notePlacementWait({ kind: 'blocked', pool: waitablePool(error), reason: error.message })
    }
    throw error
  }
}
const waiting = new Map<string, { pool: string; since: string }>()

// Even with no signal, a waiting start looks again this often.
const RECHECK_MS = 15_000

/** Something may have made room (a job or worker ended, a member suspended or went): waiting
 *  starts look again now. */
export function noteRoomFreed(): void {
  const now = [...wakers]
  wakers.clear()
  for (const wake of now) {
    wake()
  }
}

function roomOrTimeout(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      wakers.delete(done)
      resolve()
    }
    const timer = setTimeout(done, Math.min(ms, RECHECK_MS))
    timer.unref?.()
    wakers.add(done)
  })
}

/** What the waiting starts of no pool are listed under. */
export const ROOM_WAIT = ''

/**
 * A refusal a wait may outlast: the pool it names was full or its recipe had no capacity
 * (its name), or the matching hosts lacked room only (ROOM_WAIT); null for any other refusal.
 */
export function waitablePool(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('data' in error)) {
    return null
  }
  const data: unknown = error.data
  if (typeof data !== 'object' || data === null) {
    return null
  }
  if ('waitPool' in data && typeof data.waitPool === 'string') {
    return data.waitPool
  }
  return 'waitRoom' in data && data.waitRoom === true ? ROOM_WAIT : null
}

const sharedWaits = new Map<string, Promise<unknown>>()

/**
 * Tries the placement; while it is refused only because a pool is full, waits for room up to
 * waitMs and tries again. A retry of the same request joins the wait already running.
 */
export function placeWithWait<T>(
  key: string | undefined,
  waitMs: number,
  attempt: () => Promise<T>
): Promise<T> {
  if (waitMs <= 0) {
    return noteRefusal(attempt)
  }
  const shared = key ? sharedWaits.get(key) : undefined
  if (shared) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: one key is one request, whose attempts return the same type.
    return shared as Promise<T>
  }
  const id = key ?? `${Date.now()}-${Math.random()}`
  const run = (async () => {
    const deadline = Date.now() + waitMs
    try {
      for (;;) {
        try {
          return await attempt()
        } catch (error) {
          const pool = waitablePool(error)
          if (pool === null || Date.now() >= deadline) {
            if (isPlacementRefusal(error)) {
              notePlacementWait({ kind: 'blocked', pool, reason: error.message })
            }
            throw error
          }
          if (!waiting.has(id)) {
            waiting.set(id, { pool, since: new Date().toISOString() })
            if (isPlacementRefusal(error)) {
              notePlacementWait({ kind: 'queued', pool, reason: error.message })
            }
          }
          await roomOrTimeout(deadline - Date.now())
        }
      }
    } finally {
      waiting.delete(id)
      if (key) {
        sharedWaits.delete(key)
      }
    }
  })()
  if (key) {
    sharedWaits.set(key, run)
  }
  return run
}

/** Starts waiting for room in a pool now, oldest first. */
export function waitingStarts(pool: string): string[] {
  return [...waiting.values()]
    .filter((w) => w.pool === pool)
    .map((w) => w.since)
    .sort()
}
