import type { Repo } from '../../../../shared/repository/repo-types'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { WorkspaceCreationHandle } from '../lifecycle/workspace-lifecycle-creations'
import { workspaceLifecycleKey } from '../lifecycle/workspace-lifecycle-commands'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { withProjectWorktreeCreate } from '../../../workspaces/creation/worktree-create-in-flight'

export function runInWorktreeCreateProject<T>(
  args: RuntimeManagedWorktreeCreateArgs,
  repo: Repo,
  lifecycle: OrcaRuntimeService['workspaceLifecycle'],
  create: (
    request: RuntimeManagedWorktreeCreateArgs,
    creation?: WorkspaceCreationHandle
  ) => Promise<T>
): Promise<T> {
  return withProjectWorktreeCreate(repo, async () => {
    const { applyWorkspaceCreatePluginHook } =
      await import('../../../plugins/hooks/workspace-create-plugin-hook')
    const request = await applyWorkspaceCreatePluginHook(args, repo)
    args.assertResolvedCreate?.(request)
    // Listed from here: a create refused before its project resolved has nothing to show.
    const creation = lifecycle?.openCreate({
      creationId: request.creationId,
      repoId: repo.id,
      keyOf: (worktreeId) => workspaceLifecycleKey(getRepoExecutionHostId(repo), worktreeId)
    })
    return create(request, creation).finally(() => creation?.close())
  })
}
