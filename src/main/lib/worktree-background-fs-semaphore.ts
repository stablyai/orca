import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import { canonicalWorktreePath } from '../git/worktrees/catalog/worktree-path-comparison'

/**
 * Shared concurrency bound across background bulk worktree filesystem sweeps
 * (admin fingerprinting, sparse-checkout detection/revalidation, git-common
 * polling, and head-identity scans). Keeping total concurrent background fs
 * operations at <= 2 preserves at least half of Node's default 4-thread libuv
 * pool for interactive IPC, journal SQLite I/O, and Git subprocesses.
 */
export const BACKGROUND_WORKTREE_FS_CONCURRENCY = 2

/**
 * If a filesystem probe stalls past this lease (e.g. wedged network/FUSE mount),
 * release its global permit so healthy repositories continue scanning and hold
 * additional probes for the same stalled scope until the hung probe settles.
 */
export const BACKGROUND_WORKTREE_FS_STALL_RELEASE_MS = 5_000

/** Lower numeric priority wins in `PrioritySemaphore`; equal priorities stay FIFO. */
export const BACKGROUND_WORKTREE_FS_PRIORITY = {
  interactive: 0,
  background: 1
} as const

/**
 * Normalize repository paths and `.git` common dirs to one canonical scope key per repository so
 * a stall recorded by any producer quarantines all four without colliding with repo folder names.
 */
export function normalizeWorktreeFsScopeKey(rawScopeKey: string): string {
  let normalized = canonicalWorktreePath(rawScopeKey).replaceAll('\\', '/')
  while (normalized.length > 1 && normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1)
  }
  if (normalized.endsWith('/.git')) {
    normalized = normalized.slice(0, -'/.git'.length)
  }
  return normalized
}

type ScopeStallState = {
  stalledCount: number
  waiters: Set<() => void>
}

export type BackgroundWorktreeFsSlotOptions = {
  priority?: number
  signal?: AbortSignal
  scopeKey?: string
  stallReleaseMs?: number
  boundStallReleases?: boolean
}

// Cap early stall permit releases so total in-flight native FS ops (2 active + 1 stalled <= 3) never exhaust Node's 4-thread libuv pool.
const MAX_EARLY_STALL_RELEASES = 1

const backgroundWorktreeFsSemaphore = new PrioritySemaphore(BACKGROUND_WORKTREE_FS_CONCURRENCY)
const stalledScopes = new Map<string, ScopeStallState>()
const deferredStallReleases = new Set<() => void>()
let earlyReleasedStalls = 0

function waitUntilScopeUnstalled(scopeKey: string, signal?: AbortSignal): Promise<void> {
  const state = stalledScopes.get(scopeKey)
  if (!state || state.stalledCount === 0) {
    return Promise.resolve()
  }
  if (signal?.aborted) {
    return Promise.reject(signal.reason)
  }
  return new Promise<void>((resolve, reject) => {
    const onWake = (): void => {
      state.waiters.delete(onWake)
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }
    const onAbort = (): void => {
      state.waiters.delete(onWake)
      signal?.removeEventListener('abort', onAbort)
      reject(signal?.reason)
    }
    state.waiters.add(onWake)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function markScopeStalled(scopeKey: string): void {
  let state = stalledScopes.get(scopeKey)
  if (!state) {
    state = { stalledCount: 0, waiters: new Set() }
    stalledScopes.set(scopeKey, state)
  }
  state.stalledCount += 1
}

function unmarkScopeStalled(scopeKey: string): void {
  const state = stalledScopes.get(scopeKey)
  if (!state) {
    return
  }
  state.stalledCount -= 1
  if (state.stalledCount <= 0) {
    stalledScopes.delete(scopeKey)
    for (const wake of state.waiters) {
      wake()
    }
  }
}

export async function withBackgroundWorktreeFsSlot<T>(
  task: () => Promise<T>,
  options: BackgroundWorktreeFsSlotOptions = {}
): Promise<T> {
  const priority = options.priority ?? BACKGROUND_WORKTREE_FS_PRIORITY.interactive
  const scopeKey = options.scopeKey ? normalizeWorktreeFsScopeKey(options.scopeKey) : undefined
  const stallReleaseMs = options.stallReleaseMs ?? BACKGROUND_WORKTREE_FS_STALL_RELEASE_MS

  let release: (() => void) | null = null
  while (release === null) {
    if (scopeKey) {
      await waitUntilScopeUnstalled(scopeKey, options.signal)
    }
    const permit = await backgroundWorktreeFsSemaphore.acquire(priority, options.signal)
    if (scopeKey && (stalledScopes.get(scopeKey)?.stalledCount ?? 0) > 0) {
      // Another in-flight probe on this same repo/mount stalled while we waited;
      // yield the global permit immediately to healthy repos until it settles.
      permit()
      continue
    }
    release = permit
  }

  let released = false
  let markedStalled = false
  let releasedEarly = false
  const releaseOnce = (): void => {
    if (released) {
      return
    }
    released = true
    release()
  }
  const grantEarlyRelease = (): void => {
    if (released || releasedEarly) {
      return
    }
    deferredStallReleases.delete(grantEarlyRelease)
    earlyReleasedStalls += 1
    releasedEarly = true
    releaseOnce()
  }

  const stallTimer =
    stallReleaseMs > 0
      ? setTimeout(() => {
          if (released) {
            return
          }
          if (scopeKey) {
            markedStalled = true
            markScopeStalled(scopeKey)
          }
          if (!options.boundStallReleases) {
            releaseOnce()
          } else if (earlyReleasedStalls < MAX_EARLY_STALL_RELEASES) {
            grantEarlyRelease()
          } else {
            deferredStallReleases.add(grantEarlyRelease)
          }
        }, stallReleaseMs)
      : null
  stallTimer?.unref()

  try {
    options.signal?.throwIfAborted()
    return await task()
  } finally {
    if (stallTimer !== null) {
      clearTimeout(stallTimer)
    }
    deferredStallReleases.delete(grantEarlyRelease)
    if (releasedEarly) {
      earlyReleasedStalls -= 1
      const nextStalled = deferredStallReleases.values().next().value
      if (nextStalled && earlyReleasedStalls < MAX_EARLY_STALL_RELEASES) {
        nextStalled()
      }
    }
    releaseOnce()
    if (markedStalled && scopeKey) {
      unmarkScopeStalled(scopeKey)
    }
  }
}
