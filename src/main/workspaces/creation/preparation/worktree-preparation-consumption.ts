import type { AddWorktreeOptions } from '../../../git/worktrees/worktree-operation-options'
import type { WorktreeCreateTimingRecorder } from '../worktree-create-timing'

export type ConsumePreparedWorktreeArgs = {
  repoPath: string
  workspaceRoot: string
  worktreePath: string
  branch: string
  baseBranch: string
  refreshLocalBaseRef?: boolean
  options?: AddWorktreeOptions
  /** Asked once a claimed preparation is ready and before its checkout is written into place. */
  beforeAdoption?: () => void
  timing?: Pick<
    WorktreeCreateTimingRecorder,
    'time' | 'recordPreparedCheckout' | 'recordAdoptedPreparation'
  >
}
