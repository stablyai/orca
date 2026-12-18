import type { DocPreviewLinkedBoundary } from '../../../shared/document-preview/doc-preview-boundary-containment'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { ResolvedRuntimeFileWorktree } from './file-target'

export type TaskFolderDocPreviewBoundaries = {
  mirroredBoundaryPath?: string
  mirroredExcludedPaths?: string[]
  linkedBoundaries?: DocPreviewLinkedBoundary[]
}

// A host twin can share the repo id, and getRepo returns whichever registration came first.
function resolveAnchorRepoForHost(
  store: RuntimeStore,
  repoId: string,
  executionHostId: ExecutionHostId
): Repo | undefined {
  if (store.getRepoForHost) {
    return store.getRepoForHost(repoId, executionHostId)
  }
  return store
    .getRepos()
    .find((repo) => repo.id === repoId && getRepoExecutionHostId(repo) === executionHostId)
}

/** Resolves workspace-owned roots a TaskFolder's symlinks legitimately target. */
export function resolveTaskFolderDocPreviewBoundaries(
  {
    worktree,
    executionHostId
  }: { worktree: ResolvedRuntimeFileWorktree; executionHostId: ExecutionHostId },
  store: RuntimeStore
): TaskFolderDocPreviewBoundaries {
  if (!worktree.taskFolderRoot) {
    return {}
  }
  const anchorRepo = worktree.repoId
    ? resolveAnchorRepoForHost(store, worktree.repoId, executionHostId)
    : undefined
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
