import { deferUntilWslDistroRunning } from '../../wsl/discovery/wsl-distro-deferred-work'
import { runAsWslUserAct } from '../../wsl/discovery/wsl-user-act-scope'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { RemoveWorktreeResult } from '../../../shared/worktree/create-types'
import { waitForPendingWorktreeRemoval as joinPendingWorktreeRemoval } from './worktree-removal-settlement'

type DeferredResume = {
  distro: string
  resume: () => Promise<void> | undefined
  cancel: () => void
}

const deferredResumes = new Map<string, DeferredResume>()

/** Holds an interrupted removal until its stopped distro runs (E9). */
export function deferWorktreeRemovalResume(
  distro: string,
  worktreeId: string,
  resume: () => Promise<void> | undefined
): void {
  deferredResumes.get(worktreeId)?.cancel()
  const cancel = deferUntilWslDistroRunning(distro, `worktree-removal:${worktreeId}`, () => {
    if (deferredResumes.get(worktreeId)?.resume === resume) {
      deferredResumes.delete(worktreeId)
    }
    return resume()
  })
  deferredResumes.set(worktreeId, { distro, resume, cancel })
}

/** A user's re-delete of a held removal is their act on its distro, so it resumes now instead of waiting. */
export function resumeDeferredWorktreeRemovalAsUserAct(worktreeId: string): void {
  const deferred = deferredResumes.get(worktreeId)
  if (!deferred) {
    return
  }
  deferredResumes.delete(worktreeId)
  deferred.cancel()
  void runAsWslUserAct(deferred.distro, async () => {
    await deferred.resume()
  }).catch(() => {})
}

/** Joins a user's removal request to an accepted one, resuming it now if it waits on a stopped distro. */
export function waitForPendingWorktreeRemoval(
  worktreeId: string,
  hostId?: ExecutionHostId,
  deleteBranch?: boolean
): Promise<RemoveWorktreeResult> | undefined {
  const pending = joinPendingWorktreeRemoval(worktreeId, hostId, deleteBranch)
  if (pending) {
    resumeDeferredWorktreeRemovalAsUserAct(worktreeId)
  }
  return pending
}
