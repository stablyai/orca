import type { Worktree } from '../../../../../shared/worktree/types'

// Paired hosts resolve file RPCs relative to the Git checkout, without a caller-supplied root.
export function workspaceFileRoot(
  worktree:
    | Pick<Worktree, 'path' | 'hostId' | 'runtimeOwnerEnvironmentId' | 'taskFolderRoot'>
    | null
    | undefined
): string | null {
  if (!worktree) {
    return null
  }
  return worktree.runtimeOwnerEnvironmentId || (worktree.hostId && worktree.hostId !== 'local')
    ? worktree.path
    : (worktree.taskFolderRoot ?? worktree.path)
}
