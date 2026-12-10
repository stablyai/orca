import { stat } from 'node:fs/promises'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { throwIfWslStopTripped } from '../../../wsl/filesystem/wsl-stop-tripwire-scope'
import { getErrorCode, type GitWorktreeExecOptions } from '../worktree-operation-options'
import { translateWorktreePath } from './worktree-path-comparison'

const PRUNABLE_EXISTENCE_PROBE_CONCURRENCY = 8

/** Git <2.31 omits prunable fields: a linked worktree whose path is gone reads as prunable. */
export async function annotatePrunableByExistence(
  worktrees: GitWorktreeInfo[],
  repoPath: string,
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo[]> {
  const annotated = [...worktrees]
  let nextIndex = 0

  async function probeNext(): Promise<void> {
    while (nextIndex < worktrees.length) {
      throwIfSignalAborted(options.signal)
      const index = nextIndex
      nextIndex += 1
      const worktree = worktrees[index]
      // Locked registrations are never prunable; missing main paths are handled at repo level.
      if (
        !worktree ||
        worktree.isMainWorktree ||
        worktree.isBare ||
        worktree.locked ||
        worktree.prunable
      ) {
        continue
      }
      // Outside the try: a stop refusal must end the read, not read as a missing worktree.
      throwIfWslStopTripped()
      try {
        await stat(translateWorktreePath(worktree.path, repoPath, options))
      } catch (err) {
        if (getErrorCode(err) === 'ENOENT') {
          annotated[index] = { ...worktree, prunable: true }
        }
      }
    }
  }

  const workerCount = Math.min(PRUNABLE_EXISTENCE_PROBE_CONCURRENCY, worktrees.length)
  await waitForPromiseWithSignal(
    Promise.all(Array.from({ length: workerCount }, () => probeNext())),
    options.signal
  )
  throwIfSignalAborted(options.signal)
  return annotated
}
