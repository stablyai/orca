import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import { runWithGitReadCacheInvalidation } from '../../source-control/git-read-cache-invalidation'
import { resolveCreatePathAlias } from '../../../workspaces/creation/worktree-create-in-flight'
import { getClonePathComparisonKey } from './repo-clone-path'

const cloneInFlightByPath = new Map<string, Promise<void>>()

/** Canonicalizes symlinks and platform case/separators so desktop IPC and runtime clones share one lock per target. */
export async function getCanonicalClonePathLockKey(clonePath: string): Promise<string> {
  const key = getClonePathComparisonKey(await resolveCreatePathAlias(clonePath))
  // APFS is case-insensitive by default; serializing case variants on macOS prevents concurrent overlap.
  return process.platform === 'darwin' ? key.toLowerCase() : key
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
