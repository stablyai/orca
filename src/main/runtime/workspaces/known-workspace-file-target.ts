import { getRepoHostIdentityForParts } from '../../../shared/repository/repo-host-identity'
import { createRepoRowExecutionHostLookup } from '../../../shared/execution-host/worktree-execution-host-resolution'
import type { RuntimeWorkspaceCatalog } from './catalog/workspace-catalog'
import type { TopoRuntimeWithListManagedWorktrees } from './managed-workspace-operations'
import type { TopoRuntimeWithTransitionGraphReloadToTerminalState } from '../session-graph/session-graph-authority'
import {
  getConnectionExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { ResolvedWorktree } from './catalog/runtime-worktree-path-identity'
import { resolveWorktreeHostRouting } from './catalog/worktree-launch-host-repo'
import { findRuntimeWorkspaceFileOwner } from '../../../shared/file-access/runtime-workspace-file-owner'
import { RuntimePreallocatedTerminalHandles } from '../terminal/identity/preallocated-terminal-handles'
import { worktreeMetaIdentityKey } from '../../../shared/worktree/identity'

type FileTargetRequest =
  | { workspaceId: string; relativePath: string }
  | { absolutePath: string; executionHostId: ExecutionHostId; alias?: string }

export abstract class TopoRuntimeWithResolveKnownWorkspaceFileTarget extends RuntimePreallocatedTerminalHandles {
  protected abstract listResolvedWorktrees(
    ...args: Parameters<RuntimeWorkspaceCatalog['listResolvedWorktrees']>
  ): ReturnType<RuntimeWorkspaceCatalog['listResolvedWorktrees']>

  protected abstract buildRuntimeVisibilitySourceMatchersByRepoId(
    ...args: Parameters<
      TopoRuntimeWithListManagedWorktrees['buildRuntimeVisibilitySourceMatchersByRepoId']
    >
  ): ReturnType<TopoRuntimeWithListManagedWorktrees['buildRuntimeVisibilitySourceMatchersByRepoId']>

  protected abstract isRuntimeWorktreeVisible(
    ...args: Parameters<TopoRuntimeWithListManagedWorktrees['isRuntimeWorktreeVisible']>
  ): ReturnType<TopoRuntimeWithListManagedWorktrees['isRuntimeWorktreeVisible']>

  protected abstract resolveFolderWorkspaceConnectionId(
    ...args: Parameters<
      TopoRuntimeWithTransitionGraphReloadToTerminalState['resolveFolderWorkspaceConnectionId']
    >
  ): ReturnType<
    TopoRuntimeWithTransitionGraphReloadToTerminalState['resolveFolderWorkspaceConnectionId']
  >

  protected async resolveKnownWorkspaceFileTarget(
    absolutePath: string,
    executionHostId: ExecutionHostId
  ) {
    return this.findWorkspaceFileTarget(await this.listResolvedWorktrees(), {
      absolutePath,
      executionHostId
    })
  }

  peekPublishedWorkspaceFileTarget(request: FileTargetRequest) {
    const snapshot = this.resolvedWorktrees.peek()
    const target = this.findWorkspaceFileTarget(snapshot?.worktrees ?? [], request)
    // Only a published list can establish that a file is outside every workspace.
    return target ?? (snapshot ? null : undefined)
  }

  private findWorkspaceFileTarget(
    resolvedWorktrees: readonly ResolvedWorktree[],
    request: FileTargetRequest
  ) {
    const targets = new Map<
      string,
      { worktree: ResolvedWorktree; executionHostId: ExecutionHostId }
    >()
    const repos = this.store?.getRepos() ?? []
    const repoOwners = createRepoRowExecutionHostLookup(repos)
    const visibilitySourceMatchersByRepoId =
      this.buildRuntimeVisibilitySourceMatchersByRepoId(resolvedWorktrees)
    for (const worktree of resolvedWorktrees) {
      const routing = resolveWorktreeHostRouting(repos, worktree, repoOwners)
      if (routing.kind === 'ambiguous') {
        continue
      }
      if (
        !this.isRuntimeWorktreeVisible(
          worktree,
          routing.kind === 'resolved'
            ? visibilitySourceMatchersByRepoId.get(
                getRepoHostIdentityForParts(worktree.repoId, routing.hostId)
              )
            : undefined,
          true,
          undefined,
          repoOwners
        )
      ) {
        continue
      }
      const target = {
        worktree,
        executionHostId: routing.kind === 'resolved' ? routing.hostId : LOCAL_EXECUTION_HOST_ID
      }
      targets.set(`${target.executionHostId}\0${worktree.id}`, target)
    }
    for (const folderWorkspace of this.store?.getFolderWorkspaces?.() ?? []) {
      try {
        const candidateConnectionId = this.resolveFolderWorkspaceConnectionId(folderWorkspace)
        const worktree = this.folderWorkspaceToResolvedWorktree(folderWorkspace)
        const target = {
          worktree,
          executionHostId: getConnectionExecutionHostId(candidateConnectionId)
        }
        targets.set(`${target.executionHostId}\0${worktree.id}`, target)
      } catch {
        // An ambiguous folder workspace has no single filesystem authority.
      }
    }

    if ('workspaceId' in request) {
      const matches = [...targets.values()].filter(({ worktree }) =>
        request.workspaceId.startsWith('identity:')
          ? request.workspaceId.slice('identity:'.length) ===
            (worktree.identity?.key ?? worktreeMetaIdentityKey(worktree.id, worktree))
          : request.workspaceId === worktree.id
      )
      return matches.length === 1 ? { ...matches[0], relativePath: request.relativePath } : null
    }
    const { absolutePath, executionHostId, alias } = request
    const owner = findRuntimeWorkspaceFileOwner(
      [...targets.values()].map((target) => ({
        workspaceId: target.worktree.id,
        rootPath: target.worktree.path,
        executionHostId: target.executionHostId
      })),
      absolutePath,
      executionHostId,
      alias
    )
    if (!owner) {
      return null
    }
    const target = targets.get(`${owner.executionHostId}\0${owner.workspaceId}`)
    return target ? { ...target, relativePath: owner.relativePath } : null
  }
}
