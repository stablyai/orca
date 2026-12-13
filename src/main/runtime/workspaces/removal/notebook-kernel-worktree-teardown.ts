import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { shutdownNotebookKernelsUnder } from '../../../notebook/running-notebook-kernels'
import type { WorktreeSweepTracker } from './forced-sweep-settlement'
import { settleBeforeDeadline } from './settle-before-deadline'
import type { WorktreeTeardownDeps } from './worktree-teardown'

/** Only checkout deletion stops kernels; other callers keep the directory. */
export function sweepNotebookKernelsForWorktree(
  worktreeId: string,
  deps: Pick<WorktreeTeardownDeps, 'requirePhysicalStop' | 'allowUnverifiedStop'>,
  deadline: number,
  deadlineError: Error,
  sweeps: WorktreeSweepTracker
): Promise<void> {
  const worktreePath = splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
  if (!deps.requirePhysicalStop || !worktreePath) {
    return Promise.resolve()
  }
  return settleBeforeDeadline(
    sweeps.track(() => shutdownNotebookKernelsUnder(worktreePath)),
    undefined,
    deadline,
    deps.allowUnverifiedStop ? undefined : deadlineError
  )
}
