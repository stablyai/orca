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
// Resumes still asking whether their distro is stopped; a user's re-delete meanwhile is noted here.
const undecidedResumes = new Map<string, { userAsked: boolean }>()

/** Resumes an interrupted removal now, or once its stopped distro runs unless a user asks sooner. */
export async function resumeWorktreeRemovalUnlessStopped(
  worktreeId: string,
  stoppedDistro: () => Promise<string | null>,
  resume: () => Promise<void> | undefined
): Promise<void> {
  const undecided = { userAsked: false }
  undecidedResumes.set(worktreeId, undecided)
  const distro = await stoppedDistro().catch(() => null)
  if (undecidedResumes.get(worktreeId) === undecided) {
    undecidedResumes.delete(worktreeId)
  }
  if (!distro) {
    void resume()
    return
  }
  deferWorktreeRemovalResume(distro, worktreeId, stoppedDistro, resume)
  if (undecided.userAsked) {
    resumeDeferredWorktreeRemovalAsUserAct(worktreeId)
  }
}

function deferWorktreeRemovalResume(
  distro: string,
  worktreeId: string,
  stoppedDistro: () => Promise<string | null>,
  resume: () => Promise<void> | undefined
): void {
  deferredResumes.get(worktreeId)?.cancel()
  const cancel = deferUntilWslDistroRunning(distro, `worktree-removal:${worktreeId}`, () => {
    if (deferredResumes.get(worktreeId)?.resume === resume) {
      deferredResumes.delete(worktreeId)
    }
    // Its Git may look into a second distro that is still stopped.
    return resumeWorktreeRemovalUnlessStopped(worktreeId, stoppedDistro, resume)
  })
  deferredResumes.set(worktreeId, { distro, resume, cancel })
}

/** A user's re-delete of a held removal is their act on its distro, so it resumes now instead of waiting. */
function resumeDeferredWorktreeRemovalAsUserAct(worktreeId: string): void {
  const undecided = undecidedResumes.get(worktreeId)
  if (undecided) {
    undecided.userAsked = true
  }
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
