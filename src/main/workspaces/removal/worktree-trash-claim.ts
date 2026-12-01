import {
  claimWorktreeTrashPath,
  clearWorktreeTrashPath,
  recordWorktreeTrashPath
} from './worktree-removal-table'

export function createWorktreeTrashClaim(worktreeId: string) {
  let trashed = false
  return {
    onTrashed: async (trashPath: string) => {
      trashed = true
      await recordWorktreeTrashPath(worktreeId, trashPath)
    },
    onBeforeRename: (trashPath: string) => claimWorktreeTrashPath(worktreeId, trashPath),
    onRenameFailed: (trashPath: string) => clearWorktreeTrashPath(worktreeId, trashPath),
    wasTrashed: () => trashed
  }
}
