import { splitWorktreeId } from '../../../../../shared/worktree/id'
import { WorktreeRemove } from '../../../../../shared/rpc-contract/workspaces/worktree-params'
import { getLocalWorktreeCatalogVersion } from '../../../../workspaces/catalog/local-worktree-scan-generation'
import {
  getExplicitWorktreeIdSelector,
  type RuntimeWorktreeRemovalTarget
} from '../../../workspaces/catalog/runtime-worktree-selection'
import { queueWorkspaceDelete } from '../../../workspaces/lifecycle/workspace-lifecycle-commands'
import { defineMethod } from '../../core'
import { waitsForWorktreeRemoval } from '../../workspace-client-views/worktree-removal-marker-projection'
import { resolvePairedCallerHostId } from '../pairing/paired-caller-host-id'
import { guardedWorkspaceRemoval } from './guarded-workspace-removal'

export const WORKTREE_REMOVE_METHOD = defineMethod({
  name: 'worktree.rm',
  permission: 'workspace',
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
    if (!resolvedHostId && !params.guardChildWorkers) {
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
    const remove = (
      selector = params.worktree,
      hostId = resolvedHostId,
      resolvedTarget?: RuntimeWorktreeRemovalTarget
    ) =>
      queueWorkspaceDelete(runtime, selector, hostId, params, (removal) => {
        const options = {
          ...removal,
          ...(resolvedTarget ? { resolvedTarget } : {}),
          waitForBackgroundRemoval:
            params.guardChildWorkers || waitsForWorktreeRemoval(context, params)
        }
        return params.approvedNestedWorktrees
          ? runtime.removeManagedWorktreeWithNested(
              selector,
              params.approvedNestedWorktrees,
              options
            )
          : runtime.removeManagedWorktree(selector, options)
      })
    const result = params.guardChildWorkers
      ? await guardedWorkspaceRemoval(
          context,
          params.worktree,
          resolvedHostId,
          params.force === true,
          (parent, target) =>
            parent ? remove(`id:${parent.id}`, parent.hostId ?? undefined, target) : remove()
        )
      : await remove()
    return {
      removed: result.removing !== true && result.replacementCheckoutAtPath !== true,
      ...result,
      ...(repoId ? { catalogVersion: getLocalWorktreeCatalogVersion(repoId) } : {})
    }
  }
})
