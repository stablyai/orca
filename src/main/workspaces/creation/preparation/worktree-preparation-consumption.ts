import type { WorktreeCreatePhase } from '../../../../shared/worktree/creation/create-timing-vocabulary'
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
  timing?: Pick<
    WorktreeCreateTimingRecorder,
    'time' | 'recordPreparedCheckout' | 'recordAdoptedPreparation'
  >
}

export function timePhase<T>(
  args: ConsumePreparedWorktreeArgs,
  phase: WorktreeCreatePhase,
  operation: () => Promise<T>
): Promise<T> {
  return args.timing ? args.timing.time(phase, operation) : operation()
}
