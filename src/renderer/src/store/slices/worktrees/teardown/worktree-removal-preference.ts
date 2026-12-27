import type { WorktreeRemovalTarget } from '../../../../../../shared/worktree/removal/removal'
import { getWorktreeOnHostFromState } from '@/store/workspaces/selection/worktree-on-host-selector'
import type { AppState } from '@/store/types'
import type { RemoveWorktreeOptions } from './worktree-removal-options'

export function resolveWorktreeRemovalPreference(
  state: Pick<AppState, 'settings' | 'worktreesByRepo'>,
  target: WorktreeRemovalTarget,
  force: boolean | undefined,
  options: RemoveWorktreeOptions | undefined
): {
  forgetLocalOnly: boolean
  force: boolean | undefined
  options: RemoveWorktreeOptions | undefined
} {
  const forgetLocalOnly = options?.mode === 'forget-local'
  // An old force preference must not authorize discarding changes across repositories.
  const worktree = getWorktreeOnHostFromState(state, target.id, target.executionHostId ?? undefined)
  const alwaysForceDelete =
    !forgetLocalOnly &&
    state.settings?.alwaysForceDeleteWorktrees === true &&
    worktree !== undefined &&
    !worktree.taskFolderRoot
  return {
    forgetLocalOnly,
    force: alwaysForceDelete || force,
    options: alwaysForceDelete ? { ...options, allowUnverifiedPtyStop: true } : options
  }
}
