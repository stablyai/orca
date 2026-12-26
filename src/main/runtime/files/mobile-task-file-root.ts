import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../../shared/file-access/cross-platform-path'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../shared/worktree/types'

export function mobileTaskFileRoot(
  worktree: Pick<Worktree, 'path' | 'taskFolderRoot' | 'taskFolderMembers'>,
  executionHostId: string | undefined
): string | undefined {
  const root = worktree.taskFolderRoot
  if (
    executionHostId === LOCAL_EXECUTION_HOST_ID &&
    root &&
    root !== worktree.path &&
    isPathInsideOrEqual(root, worktree.path) &&
    worktree.taskFolderMembers?.some(
      (member) =>
        member.checkoutPath &&
        normalizeRuntimePathForComparison(member.checkoutPath) ===
          normalizeRuntimePathForComparison(worktree.path)
    )
  ) {
    return root
  }
  return undefined
}
