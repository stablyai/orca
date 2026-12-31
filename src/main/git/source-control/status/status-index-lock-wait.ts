import { access, stat } from 'node:fs/promises'
import * as path from 'node:path'
import { BoundedMap } from '#shared/collections/bounded-map'
import { delayUnlessAborted } from '#shared/concurrency/abort-aware-delay'
import { withBackgroundWorktreeFsSlot } from '../../../lib/worktree-background-fs-semaphore'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'
import { isMissingCommandBinaryError } from '../../command-runner/process-capture/exec-error'
import { resolveGitDir } from '../resolve-git-dir'

const INDEX_LOCK_POLL_MS = 50
// Commits and staging release the lock well within this; a crashed Git can leave it forever.
const INDEX_LOCK_MAX_WAIT_MS = 1_000
const FILE_SLOT_WAIT_MS = 20

/** Locks that outlived a full wait; later reads skip waiting until a different lock appears. */
const staleIndexLocks = new BoundedMap<string, string>({ maxEntries: 64 })

/**
 * Resolves once the Git folder answers. A read on a hung drive never ends, and four of them stop all
 * file access, so the first read takes a shared slot; with none free, Git hangs in its own process.
 */
async function waitUntilGitDirAnswers(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<void> {
  const inSlot = <T>(scopeKey: string, read: () => Promise<T>): Promise<T> =>
    withBackgroundWorktreeFsSlot(read, {
      signal: AbortSignal.timeout(FILE_SLOT_WAIT_MS),
      scopeKey,
      boundStallReleases: true
    })
  try {
    const gitDir = await inSlot(worktreePath, () => resolveGitDir(worktreePath, options))
    // Linked worktrees share the scope of their repository, as in its other background looks.
    const repositoryDir = gitDir.replace(/[\\/]worktrees[\\/][^\\/]+$/, '')
    await inSlot(repositoryDir, () => pathExists(path.join(gitDir, 'index.lock')))
  } catch {
    await gitExecFileAsync(
      ['rev-parse', '--git-dir'],
      gitReadOptionsForWorktree(worktreePath, options)
    ).catch((error) => {
      // Only an exit code or a missing folder is an answer; a killed or abandoned Git can mean a hung drive.
      if (typeof error?.code !== 'number' && !isMissingCommandBinaryError(error)) {
        throw error
      }
    })
  }
}

/** Defer status while Git rewrites the index (e.g. an agent mid-commit) so the read sees the settled result. */
export async function waitForIndexLockRelease(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<void> {
  await waitUntilGitDirAnswers(worktreePath, options)
  try {
    // Linked worktrees keep their index, and its lock, under the gitdir their `.git` file names.
    const lockPath = path.join(await resolveGitDir(worktreePath, options), 'index.lock')
    if (!(await pathExists(lockPath))) {
      staleIndexLocks.delete(lockPath)
      return
    }
    const identity = await readLockIdentity(lockPath)
    if (identity !== null && staleIndexLocks.get(lockPath) === identity) {
      return
    }
    const deadline = performance.now() + INDEX_LOCK_MAX_WAIT_MS
    while (performance.now() < deadline) {
      if (options.signal?.aborted) {
        return
      }
      await (options.signal
        ? delayUnlessAborted(INDEX_LOCK_POLL_MS, options.signal)
        : new Promise((resolve) => setTimeout(resolve, INDEX_LOCK_POLL_MS)))
      if (!(await pathExists(lockPath))) {
        return
      }
    }
    // Only the same lock surviving the whole wait is stale; a fresh one deserves its own wait.
    if (identity !== null && (await readLockIdentity(lockPath)) === identity) {
      staleIndexLocks.set(lockPath, identity)
    }
  } catch {
    // Deferral is an optimization; any probe failure reads status immediately.
  }
}

export async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

async function readLockIdentity(lockPath: string): Promise<string | null> {
  try {
    const stats = await stat(lockPath)
    return `${stats.mtimeMs}:${stats.ino}`
  } catch {
    return null
  }
}
