import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'

/**
 * Shared concurrency bound across background bulk worktree filesystem sweeps
 * (admin fingerprinting, sparse-checkout detection/revalidation, git-common
 * polling, and head-identity scans). Keeping total concurrent background fs
 * operations at <= 2 preserves at least half of Node's default 4-thread libuv
 * pool for interactive IPC, journal SQLite I/O, and Git subprocesses.
 */
export const BACKGROUND_WORKTREE_FS_CONCURRENCY = 2

const backgroundWorktreeFsSemaphore = new PrioritySemaphore(BACKGROUND_WORKTREE_FS_CONCURRENCY)

export async function withBackgroundWorktreeFsSlot<T>(
  task: () => Promise<T>,
  options: { priority?: number; signal?: AbortSignal } = {}
): Promise<T> {
  const release = await backgroundWorktreeFsSemaphore.acquire(options.priority ?? 0, options.signal)
  try {
    return await task()
  } finally {
    release()
  }
}
