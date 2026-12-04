import { WorktreeRemove } from '../../../../../shared/rpc-contract/workspaces/worktree-params'
import { splitWorktreeId } from '../../../../../shared/worktree/id'
import {
  ARCHIVE_HOOK_APPROVAL_TIMEOUT_MS,
  ArchiveHookApprovalParams,
  type ArchiveHookApproval,
  type ArchiveHookApprovalRequest
} from '../../../../../shared/worktree/removal/archive-hook-decision'
import {
  getRepoDialableSshTargetId,
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { scopeHooksToRepoKind } from '../../../../../shared/folder-workspaces/folder-workspace-hooks'
import type { WorkspaceHookOwner } from '../../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import { getLocalWorktreeCatalogVersion } from '../../../../workspaces/catalog/local-worktree-scan-generation'
import { resolveWorktreeRemovalRepoOwner } from '../../../../workspaces/removal/worktree-removal-repo-owner'
import {
  archiveTrust,
  archiveUsesLocalSettings,
  readApprovalOrcaYamlHooks
} from '../../../../workspace-hooks/archive-hook-trust-content'
import { hashOrcaHookTrustContent } from '../../../../workspace-hooks/created-worktree-setup-trust'
import { getExplicitWorktreeIdSelector } from '../../../workspaces/catalog/runtime-worktree-selection'
import { queueWorkspaceDelete } from '../../../workspaces/lifecycle/workspace-lifecycle-commands'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { defineMethod, notShared } from '../../core'
import { waitsForWorktreeRemoval } from '../../workspace-client-views/worktree-removal-marker-projection'
import { resolvePairedCallerHostId } from '../pairing/paired-caller-host-id'

export const WORKTREE_REMOVE_METHOD = defineMethod({
  name: 'worktree.rm',
  ...notShared('workspace'),
  params: WorktreeRemove,
  handler: async (params, context) => {
    const { runtime } = context
    if (runtime.ownsRecipeWorkspaceRemoval?.(params)) {
      return runtime.removeRecipeWorkspace(params)
    }
    // Translate a paired client's runtime-local host spelling before host-qualified reads.
    let resolvedHostId = resolvePairedCallerHostId(
      () => runtime.listRepos(),
      params.worktree,
      params.hostId
    )
    // Older mobile omits hostId; resolve ambiguity before pinning removal and refuse ids shared by two hosts.
    if (!resolvedHostId) {
      try {
        resolvedHostId = (await runtime.showManagedWorktree(params.worktree)).hostId
        if (!resolvedHostId) {
          throw new Error('worktree.rm could not resolve the workspace host')
        }
      } catch (error) {
        // Git may omit a stale path: selector_not_found must reach removeManagedWorktree; propagate other resolution failures.
        if (!(error instanceof Error) || error.message !== 'selector_not_found') {
          throw error
        }
      }
    }
    // Parse id: selectors for repo stamping; resolving again scans and rejects ids shared by hosts. Leave other selectors unstamped.
    const explicitWorktreeId = getExplicitWorktreeIdSelector(params.worktree)
    const repoId = explicitWorktreeId ? splitWorktreeId(explicitWorktreeId)?.repoId : undefined
    const result = await queueWorkspaceDelete(
      runtime,
      params.worktree,
      resolvedHostId,
      params,
      async (removal) => {
        const options = {
          ...removal,
          waitForBackgroundRemoval: waitsForWorktreeRemoval(context, params)
        }
        return params.approvedNestedWorktrees
          ? runtime.removeManagedWorktreeWithNested(
              params.worktree,
              params.approvedNestedWorktrees,
              options
            )
          : runtime.removeManagedWorktree(params.worktree, options)
      }
    )
    return {
      removed: result.removing !== true && result.replacementCheckoutAtPath !== true,
      ...result,
      ...(repoId ? { catalogVersion: getLocalWorktreeCatalogVersion(repoId) } : {})
    }
  }
})

/** Asked of the desktop runtime: what its window's Delete would do with this workspace's archive hook. */
export const WORKTREE_ARCHIVE_HOOK_APPROVAL_METHOD = defineMethod({
  name: 'worktree.archiveHookApproval',
  ...notShared('workspace'),
  params: ArchiveHookApprovalParams,
  handler: (params, { runtime, signal }) => {
    if ('folderWorkspaceId' in params) {
      const target = runtime.getFolderArchiveTarget(params.folderWorkspaceId)
      if (!target) {
        return { decision: 'undecided' } as const
      }
      if (target.hostId !== LOCAL_EXECUTION_HOST_ID) {
        return { decision: 'no-hook' } as const
      }
      const owner = target.owner
      return owner
        ? requestArchiveApproval(runtime, { ...params, hostId: target.hostId }, () => owner, signal)
        : approveNoSharedArchive()
    }
    return requestArchiveApproval(
      runtime,
      params,
      () => resolveWorktreeHookOwner(runtime, params.worktreeId, params.hostId),
      signal
    )
  }
})

async function requestArchiveApproval(
  runtime: OrcaRuntimeService,
  request: ArchiveHookApprovalRequest,
  resolveOwner: () => WorkspaceHookOwner | undefined,
  signal?: AbortSignal
): Promise<ArchiveHookApproval> {
  const owner = resolveOwner()
  if (owner && !getRepoDialableSshTargetId(owner) && isRepoOnCatalogHost(owner)) {
    // Resolve local-only and hook-free repos via bounded pre-check before touching the renderer so stalled Settings scans cannot delay them.
    if (archiveUsesLocalSettings(owner)) {
      return approveNoSharedArchive()
    }
    const readSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(ARCHIVE_HOOK_APPROVAL_TIMEOUT_MS)])
      : AbortSignal.timeout(ARCHIVE_HOOK_APPROVAL_TIMEOUT_MS)
    let shared: ReturnType<typeof scopeHooksToRepoKind>
    try {
      shared = scopeHooksToRepoKind(owner, await readApprovalOrcaYamlHooks(owner.path, readSignal))
    } catch {
      signal?.throwIfAborted()
      return { decision: 'undecided' }
    }
    const trust = archiveTrust(owner, shared)
    if (trust === null) {
      // Pin "nothing needed approval" so a script added before the delete is refused, not run.
      return approveNoSharedArchive()
    }
    return runtime.requestArchiveHookApproval(
      { ...request, prefetchedArchiveScript: trust.scriptContent },
      signal
    )
  }
  return runtime.requestArchiveHookApproval(request, signal)
}

function approveNoSharedArchive(): ArchiveHookApproval {
  return { decision: 'run', approvedArchiveHash: hashOrcaHookTrustContent('') }
}

function resolveWorktreeHookOwner(
  runtime: OrcaRuntimeService,
  worktreeId: string,
  hostId: string | undefined
): WorkspaceHookOwner | undefined {
  // The id names the repo; re-resolving the checkout would rescan the repo's worktrees.
  const repoId = splitWorktreeId(worktreeId)?.repoId
  if (!repoId) {
    return undefined
  }
  const repos = runtime.listRepos()
  const owner = resolveWorktreeRemovalRepoOwner(
    { getRepos: () => repos, getRepo: (id) => repos.find((repo) => repo.id === id) },
    repoId,
    normalizeExecutionHostId(hostId) ?? undefined
  )
  return owner.kind === 'resolved' ? owner.repo : undefined
}
