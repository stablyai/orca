import type { OrcaRuntimeService } from '../../orca-runtime'
import { getWorktreeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { PipelineResourceWorkspace } from './pipeline-local-targets'

export function pipelineResourceWorkspaceLookup(
  runtime: OrcaRuntimeService,
  options?: { activeOnly: boolean }
) {
  return async (id: string): Promise<PipelineResourceWorkspace | undefined> => {
    const worktree = await runtime
      .showManagedWorktree(`id:${id}`, 'local', {
        matchFolders: true
      })
      .catch(() => undefined)
    if (
      !worktree?.instanceId ||
      worktree.id !== id ||
      (options?.activeOnly && worktree.isArchived)
    ) {
      return undefined
    }
    const repo = runtime.requireStore().getRepo(worktree.repoId)
    if (!repo) {
      return undefined
    }
    return {
      id,
      instanceId: worktree.instanceId,
      path: worktree.path,
      projectId: worktree.projectId ?? worktree.repoId,
      hostId: getWorktreeExecutionHostId(worktree, repo),
      kind: isFolderRepo(repo) ? 'folder' : 'git'
    }
  }
}
