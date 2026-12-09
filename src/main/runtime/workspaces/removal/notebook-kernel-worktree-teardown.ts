import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { shutdownNotebookKernelsUnder } from '../../../notebook/running-notebook-kernels'
import type { WorktreeSweepTracker } from './forced-sweep-settlement'
import { settleBeforeDeadline } from './settle-before-deadline'
import type { WorktreeTeardownDeps } from './worktree-teardown'

/** Notebook kernels are Orca children on no PTY surface; Windows cannot delete a folder that is a kernel's cwd. Only checkout deletion needs this: other callers keep the directory. */
export function sweepNotebookKernelsForWorktree(
  worktreeId: string,
  deps: Pick<
    WorktreeTeardownDeps,
    'requirePhysicalStop' | 'resolvedConnectionId' | 'resolvedRuntimeEnvironmentId'
  >,
  deadline: number,
  sweeps: WorktreeSweepTracker
): Promise<void> {
  const worktreePath = splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
  // Kernels run on this machine only; SSH and runtime-environment checkouts are elsewhere.
  if (
    !deps.requirePhysicalStop ||
    !worktreePath ||
    deps.resolvedConnectionId ||
    deps.resolvedRuntimeEnvironmentId
  ) {
    return Promise.resolve()
  }
  return settleBeforeDeadline(
    sweeps.track(() => shutdownNotebookKernelsUnder(worktreePath)),
    undefined,
    deadline
  )
}
