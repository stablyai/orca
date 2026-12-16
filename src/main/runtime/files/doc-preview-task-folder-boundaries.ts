import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { ResolvedRuntimeFileWorktree } from './file-target'

export type TaskFolderDocPreviewBoundaries = {
  mirroredBoundaryPath?: string
  mirroredExcludedPaths?: string[]
  extraBoundaryPaths?: string[]
}

/** Resolves workspace-owned roots a TaskFolder's symlinks legitimately target. */
export function resolveTaskFolderDocPreviewBoundaries(
  worktree: ResolvedRuntimeFileWorktree,
  store: RuntimeStore
): TaskFolderDocPreviewBoundaries {
  if (!worktree.taskFolderRoot) {
    return {}
  }
  const anchorRepo = worktree.repoId ? store.getRepo(worktree.repoId) : undefined
  const mirroredBoundaryPath =
    anchorRepo?.kind === 'folder' && anchorRepo.path ? anchorRepo.path : undefined
  const extraBoundaryPaths: string[] = []
  const mirroredExcludedPaths: string[] = []
  for (const member of worktree.taskFolderMembers ?? []) {
    if (member.kind === 'folder' && member.sourcePath) {
      extraBoundaryPaths.push(member.sourcePath)
    }
    if (member.checkoutPath) {
      mirroredExcludedPaths.push(member.checkoutPath)
    }
  }
  return {
    ...(mirroredBoundaryPath ? { mirroredBoundaryPath } : {}),
    ...(mirroredBoundaryPath && mirroredExcludedPaths.length > 0 ? { mirroredExcludedPaths } : {}),
    ...(extraBoundaryPaths.length > 0 ? { extraBoundaryPaths } : {})
  }
}
