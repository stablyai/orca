import { dirname } from 'node:path'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import { runWithGitReadCacheInvalidation } from '../../source-control/git-read-cache-invalidation'
import { resolveCreatePathAlias } from '../../../workspaces/creation/worktree-create-in-flight'
import { getClonePathComparisonKey } from './repo-clone-path'

const MAX_LOCK_REACQUIRE_ATTEMPTS = 5
const cloneInFlightByPath = new Map<string, Promise<void>>()

export type ResolvedCloneLockTarget = {
  lockKey: string
  resolvedClonePath: string
  resolvedDestination: string
}

async function resolveCloneLockTarget(clonePath: string): Promise<ResolvedCloneLockTarget> {
  const canonicalClonePath = await resolveCreatePathAlias(clonePath)
  const key = getClonePathComparisonKey(canonicalClonePath)
  // APFS is case-insensitive by default; serializing case variants on macOS prevents concurrent overlap.
  const lockKey = process.platform === 'darwin' ? key.toLowerCase() : key
  // On Windows, realpath expands mapped/subst drives to UNC or underlying paths; keep the caller's drive spelling for git/fs ops while locking on the canonical key.
  const operatingClonePath = process.platform === 'win32' ? clonePath : canonicalClonePath
  return {
    lockKey,
    resolvedClonePath: operatingClonePath,
    resolvedDestination: dirname(operatingClonePath)
  }
}

/** Canonicalizes symlinks and platform case/separators so desktop IPC and runtime clones share one lock per target. */
export async function getCanonicalClonePathLockKey(clonePath: string): Promise<string> {
  return (await resolveCloneLockTarget(clonePath)).lockKey
}

/** Acquires the canonical path lock and re-acquires if an ancestor symlink target changed while waiting. */
export async function runWithResolvedClonePathLock<T>(
  clonePath: string,
  task: (target: ResolvedCloneLockTarget) => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  for (let attempt = 0; attempt < MAX_LOCK_REACQUIRE_ATTEMPTS; attempt += 1) {
    throwIfSignalAborted(signal)
    const initial = await resolveCloneLockTarget(clonePath)
    let matched = false
    let output!: T
    await runWithClonePathLock(
      initial.lockKey,
      async () => {
        const current = await resolveCloneLockTarget(clonePath)
        if (current.lockKey !== initial.lockKey) {
          return
        }
        matched = true
        output = await task(current)
      },
      signal
    )
    if (matched) {
      return output
    }
  }
  throw new Error('Clone destination changed repeatedly while waiting for its lock.')
}

export async function runWithClonePathLock<T>(
  clonePathKey: string,
  task: () => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  throwIfSignalAborted(signal)
  const previous = cloneInFlightByPath.get(clonePathKey) ?? Promise.resolve()
  const { promise: current, resolve: release } = Promise.withResolvers<void>()
  const tail = previous.then(
    () => current,
    () => current
  )
  cloneInFlightByPath.set(clonePathKey, tail)
  try {
    await waitForPromiseWithSignal(previous, signal)
    throwIfSignalAborted(signal)
    return await runWithGitReadCacheInvalidation(task)
  } finally {
    release()
    // A cancelled waiter can finish before the preceding clone releases the path.
    void tail.then(() => {
      if (cloneInFlightByPath.get(clonePathKey) === tail) {
        cloneInFlightByPath.delete(clonePathKey)
      }
    })
  }
}
