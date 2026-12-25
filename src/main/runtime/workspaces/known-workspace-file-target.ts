import { getRepoHostIdentityForParts } from '../../../shared/repository/repo-host-identity'
import { createRepoRowExecutionHostLookup } from '../../../shared/execution-host/worktree-execution-host-resolution'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { RuntimeManagedWorktreeQueries } from './catalog/runtime-managed-worktree-queries'
import {
  getConnectionExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { ResolvedWorktree } from './catalog/runtime-worktree-path-identity'
import { resolveWorktreeHostRouting } from './catalog/worktree-launch-host-repo'
import { findRuntimeWorkspaceFileOwner } from '../../../shared/file-access/runtime-workspace-file-owner'
import { worktreeMetaIdentityKey } from '../../../shared/worktree/identity'

export type FileTargetRequest =
  | { workspaceId: string; relativePath: string }
  | { absolutePath: string; executionHostId: ExecutionHostId; alias?: string }

export type RuntimeWorkspaceFileTargetHost = {
  getStore(): RuntimeStore | null
  listResolvedWorktrees(): Promise<ResolvedWorktree[]>
  peekResolvedWorktrees(): readonly ResolvedWorktree[] | undefined
  buildVisibilityMatchers: RuntimeManagedWorktreeQueries['buildVisibilityMatchers']
  isWorktreeVisible: RuntimeManagedWorktreeQueries['isVisible']
  resolveFolderWorkspaceConnectionId(workspace: FolderWorkspace): string | null
  folderWorkspaceToResolvedWorktree(workspace: FolderWorkspace): ResolvedWorktree
}

export class RuntimeWorkspaceFileTargetLookup {
  constructor(private readonly host: RuntimeWorkspaceFileTargetHost) {}

  async resolveKnown(absolutePath: string, executionHostId: ExecutionHostId) {
    return this.find(await this.host.listResolvedWorktrees(), {
      absolutePath,
      executionHostId
    })
  }

  peekPublished(request: FileTargetRequest) {
    const worktrees = this.host.peekResolvedWorktrees()
    const target = this.find(worktrees ?? [], request)
    // Only a published list can establish that a file is outside every workspace.
    return target ?? (worktrees ? null : undefined)
  }

  private find(resolvedWorktrees: readonly ResolvedWorktree[], request: FileTargetRequest) {
    const targets = new Map<
      string,
      { worktree: ResolvedWorktree; executionHostId: ExecutionHostId }
    >()
    const repos = this.host.getStore()?.getRepos() ?? []
    const repoOwners = createRepoRowExecutionHostLookup(repos)
    const visibilitySourceMatchersByRepoId = this.host.buildVisibilityMatchers(resolvedWorktrees)
    for (const worktree of resolvedWorktrees) {
      const routing = resolveWorktreeHostRouting(repos, worktree, repoOwners)
      if (routing.kind === 'ambiguous') {
        continue
      }
      if (
        !this.host.isWorktreeVisible(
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
    for (const folderWorkspace of this.host.getStore()?.getFolderWorkspaces?.() ?? []) {
      try {
        const candidateConnectionId = this.host.resolveFolderWorkspaceConnectionId(folderWorkspace)
        const worktree = this.host.folderWorkspaceToResolvedWorktree(folderWorkspace)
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
