import type { DocPreviewLinkedBoundary } from '../../../shared/document-preview/doc-preview-boundary-containment'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { ResolvedRuntimeFileWorktree } from './file-target'

export type TaskFolderDocPreviewBoundaries = {
  mirroredBoundaryPath?: string
  mirroredExcludedPaths?: string[]
  linkedBoundaries?: DocPreviewLinkedBoundary[]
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
  const linkedBoundaries: DocPreviewLinkedBoundary[] = []
  const mirroredExcludedPaths: string[] = []
  for (const member of worktree.taskFolderMembers ?? []) {
    if (member.kind === 'folder' && member.sourcePath && member.checkoutPath) {
      linkedBoundaries.push({ linkPath: member.checkoutPath, sourcePath: member.sourcePath })
    }
    if (member.checkoutPath) {
      mirroredExcludedPaths.push(member.checkoutPath)
    }
  }
  return {
    ...(mirroredBoundaryPath ? { mirroredBoundaryPath } : {}),
    ...(mirroredBoundaryPath && mirroredExcludedPaths.length > 0 ? { mirroredExcludedPaths } : {}),
    ...(linkedBoundaries.length > 0 ? { linkedBoundaries } : {})
  }
}
