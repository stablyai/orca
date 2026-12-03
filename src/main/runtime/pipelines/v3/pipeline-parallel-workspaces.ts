import {
  getWorktreeExecutionHostId,
  isRepoOnCatalogHost
} from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { getProjectHostSetupForRepo } from '../../../../shared/project/host-setup/project-host-setup-lookup'
import type { ParallelWorkspaceBinding } from '../../../../shared/pipelines/v3/pipeline-parallel-contracts'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { pipelineCommit } from '../pipeline-evidence'
import { blockedParallelBranch } from './pipeline-parallel-stage'
import type { ParallelAttempt } from './pipeline-parallel-state'

type WorkspaceRuntime = Pick<
  OrcaRuntimeService,
  'showManagedWorktree' | 'createManagedWorktree' | 'requireStore'
>

export function pipelineParallelWorkspacePlacement(runtime: WorkspaceRuntime) {
  return async ({ selector: { scope, attemptId }, pin }: ParallelAttempt) => {
    const parent = await runtime
      .showManagedWorktree(`id:${scope.workspaceId}`, 'local', { matchFolders: true })
      .catch(() => undefined)
    const store = runtime.requireStore()
    const repo = parent && store.getRepo(parent.repoId)
    if (
      !parent ||
      !repo ||
      parent.id !== scope.workspaceId ||
      parent.instanceId !== scope.workspaceInstanceId ||
      (parent.projectId ?? repo.id) !== scope.projectId ||
      getWorktreeExecutionHostId(parent, repo) !== scope.hostId
    ) {
      return blockedParallelBranch('target_changed')
    }
    if (pin.workspace.kind === 'current') {
      return {
        ownership: 'borrowed',
        id: parent.id,
        instanceId: scope.workspaceInstanceId,
        projectId: scope.projectId,
        hostId: scope.hostId
      } satisfies ParallelWorkspaceBinding
    }
    const sourceCommit = pin.sourceCommit
    if (
      !sourceCommit ||
      scope.hostId !== 'local' ||
      isFolderRepo(repo) ||
      !isRepoOnCatalogHost(repo) ||
      isWslUncPath(repo.path) ||
      isWslUncPath(parent.path)
    ) {
      return blockedParallelBranch('unsupported')
    }
    if (
      getProjectHostSetupForRepo(store.getProjectHostSetups?.() ?? [], repo).projectId !==
      scope.projectId
    ) {
      return blockedParallelBranch('target_changed')
    }
    const name = `pipeline-${attemptId.slice(-48)}`
    const { worktree } = await runtime.createManagedWorktree({
      repoSelector: `id:${repo.id}`,
      name,
      branchNameOverride: name,
      branchIntent: 'create-exact',
      baseBranch: sourceCommit,
      creationId: attemptId,
      assertResolvedCreate: (resolved) => {
        if (
          resolved.name !== name ||
          resolved.branchNameOverride !== name ||
          resolved.baseBranch !== sourceCommit
        ) {
          throw new Error('pipeline_parallel_worktree_request_changed')
        }
      },
      runHooks: false,
      setupDecision: 'skip',
      suppressDefaultTabs: true,
      refreshLocalBaseRefOnWorktreeCreate: false,
      activate: false,
      lineage: { parentWorktree: parent.id }
    })
    if (
      !worktree.instanceId ||
      worktree.id === parent.id ||
      worktree.instanceId === parent.instanceId ||
      worktree.repoId !== repo.id ||
      (worktree.projectId ?? repo.id) !== scope.projectId ||
      getWorktreeExecutionHostId(worktree, repo) !== scope.hostId ||
      worktree.branch !== `refs/heads/${name}` ||
      (await pipelineCommit(worktree.path)) !== sourceCommit
    ) {
      throw new Error('pipeline_parallel_worktree_unconfirmed')
    }
    return {
      ownership: 'owned',
      id: worktree.id,
      instanceId: worktree.instanceId,
      projectId: scope.projectId,
      hostId: scope.hostId,
      creationId: attemptId,
      sourceCommit
    } satisfies ParallelWorkspaceBinding
  }
}
