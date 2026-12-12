import { stat } from 'node:fs/promises'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import { mapWithConcurrencyUntilFailure } from '../../../../shared/concurrency/map-with-concurrency'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { throwIfWslStopTripped } from '../../../wsl/filesystem/wsl-stop-tripwire-scope'
import { getErrorCode, type GitWorktreeExecOptions } from '../worktree-operation-options'
import { translateWorktreePath } from '../../command-runner/host-routing/wsl-path-translation'

const PRUNABLE_EXISTENCE_PROBE_CONCURRENCY = 8

/** Git <2.31 omits prunable fields: a linked worktree whose path is gone reads as prunable. */
export async function annotatePrunableByExistence(
  worktrees: GitWorktreeInfo[],
  repoPath: string,
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo[]> {
  const annotated = [...worktrees]
  // Until-failure, not Promise.all: after a stop refusal no worker may start another stat, and the
  // read must not settle (ending its tripwire scope) while a worker is still mid-queue.
  await waitForPromiseWithSignal(
    mapWithConcurrencyUntilFailure(
      worktrees,
      PRUNABLE_EXISTENCE_PROBE_CONCURRENCY,
      async (worktree, index) => {
        throwIfSignalAborted(options.signal)
        // Locked registrations are never prunable; missing main paths are handled at repo level.
        if (
          !worktree ||
          worktree.isMainWorktree ||
          worktree.isBare ||
          worktree.locked ||
          worktree.prunable
        ) {
          return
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
    ),
    options.signal
  )
  throwIfSignalAborted(options.signal)
  return annotated
}
