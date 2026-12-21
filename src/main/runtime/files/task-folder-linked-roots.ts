import type { DocPreviewFileTarget } from '../../../shared/document-preview/doc-preview-linked-document'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { RuntimeFileExplorerPath } from './file-target'

/** Registered folders a TaskFolder links to, read from the store so clients cannot name them. */
export function resolveTaskFolderLinkedRoots(
  { worktree, executionHostId }: Pick<RuntimeFileExplorerPath, 'worktree' | 'executionHostId'>,
  store: RuntimeStore
): Pick<DocPreviewFileTarget, 'linkedProjectPath' | 'linkedCompanionPaths'> {
  if (!worktree.taskFolderRoot) {
    return {}
  }
  // Hosts can share a repo id, and getRepo returns whichever registered first.
  const project = store.getRepoForHost
    ? store.getRepoForHost(worktree.repoId, executionHostId)
    : store
        .getRepos()
        .find(
          (repo) => repo.id === worktree.repoId && getRepoExecutionHostId(repo) === executionHostId
        )
  return {
    linkedProjectPath: project?.kind === 'folder' ? project.path : undefined,
    linkedCompanionPaths: (worktree.taskFolderMembers ?? [])
      .filter((member) => member.kind === 'folder')
      .map((member) => member.sourcePath)
  }
}
