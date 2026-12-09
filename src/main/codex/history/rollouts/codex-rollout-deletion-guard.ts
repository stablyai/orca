import { basename } from 'node:path'

// Rollout names a cleanup is deleting, counted per concurrent hold.
const heldRollouts = new Map<string, number>()
// Async links that give a rollout a new name, so a hold can wait for ones already started.
const linksInFlight = new Map<string, Set<Promise<unknown>>>()
// Off-main backfill/heal jobs that must stop and exit before a deletion hold returns.
const deletionStoppers = new Set<() => Promise<void>>()
// Waiters blocked until every active deletion hold is released.
const holdClearWaiters = new Set<() => void>()

/** Registers an off-main job stopper invoked and awaited whenever a deletion hold begins. */
export function registerCodexRolloutDeletionStopper(stopper: () => Promise<void>): () => void {
  deletionStoppers.add(stopper)
  return () => {
    deletionStoppers.delete(stopper)
  }
}

export function hasActiveCodexRolloutDeletionHolds(): boolean {
  return heldRollouts.size > 0
}

/** Waits until no deletion holds are active, bounded by timeoutMs so a leaked hold cannot hang. */
export async function waitForCodexRolloutDeletionHoldsToClear(
  timeoutMs = 30_000
): Promise<boolean> {
  if (heldRollouts.size === 0) {
    return true
  }
  return new Promise<boolean>((resolve) => {
    let settled = false
    const finish = (cleared: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      holdClearWaiters.delete(onClear)
      clearTimeout(timer)
      resolve(cleared)
    }
    const onClear = (): void => {
      if (heldRollouts.size === 0) {
        finish(true)
      }
    }
    const timer = setTimeout(() => finish(heldRollouts.size === 0), timeoutMs)
    timer.unref()
    holdClearWaiters.add(onClear)
    if (heldRollouts.size === 0) {
      finish(true)
    }
  })
}

/** Archived `.jsonl.zst` and live `.jsonl` names are one rollout. */
function rolloutKey(path: string): string {
  const name = basename(path)
  return name.endsWith('.zst') ? name.slice(0, -'.zst'.length) : name
}

// Deletion holds taken this run, so work spanning an await can tell a deletion came and went.
let deletionHoldsTaken = 0

/** Changes whenever a deletion hold is taken for any rollout. */
export function codexRolloutDeletionEpoch(): number {
  return deletionHoldsTaken
}

export function isCodexRolloutHeldForDeletion(path: string): boolean {
  return heldRollouts.size > 0 && heldRollouts.has(rolloutKey(path))
}

/** Runs an async link of this rollout unless a cleanup holds it; a hold waits for it to settle. */
export async function linkCodexRolloutUnlessHeld<T>(
  sourcePath: string,
  createLink: () => Promise<T>
): Promise<T | 'held'> {
  const key = rolloutKey(sourcePath)
  if (heldRollouts.has(key)) {
    return 'held'
  }
  const pending = createLink()
  const inFlight = linksInFlight.get(key) ?? new Set()
  linksInFlight.set(key, inFlight)
  inFlight.add(pending)
  try {
    return await pending
  } finally {
    inFlight.delete(pending)
    if (inFlight.size === 0) {
      linksInFlight.delete(key)
    }
  }
}

/**
 * Stops history passes from giving a rollout a new name while every name it has is deleted, once
 * links already under way have landed theirs. Synchronous links check the hold in the same tick.
 */
export async function holdCodexRolloutForDeletion(path: string): Promise<() => void> {
  const key = rolloutKey(path)
  heldRollouts.set(key, (heldRollouts.get(key) ?? 0) + 1)
  deletionHoldsTaken += 1
  let released = false
  const release = (): void => {
    if (released) {
      return
    }
    released = true
    const remaining = (heldRollouts.get(key) ?? 1) - 1
    if (remaining > 0) {
      heldRollouts.set(key, remaining)
    } else {
      heldRollouts.delete(key)
    }
    if (heldRollouts.size === 0 && holdClearWaiters.size > 0) {
      for (const notify of Array.from(holdClearWaiters)) {
        notify()
      }
    }
  }
  const inFlight = linksInFlight.get(key)
  if (inFlight) {
    await Promise.allSettled(Array.from(inFlight))
  }
  if (deletionStoppers.size > 0) {
    const stopperResults = await Promise.allSettled(
      Array.from(deletionStoppers).map((stop) => Promise.resolve().then(stop))
    )
    const failed = stopperResults.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected'
    )
    if (failed) {
      release()
      throw failed.reason
    }
  }
  return release
}
