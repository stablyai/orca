import { worktreeRemovalCallerConflict } from '../../../../../shared/worktree/removal/worktree-removal-caller'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { splitWorktreeId } from '../../../../../shared/worktree/id'
import { WorktreeRemove } from '../../../../../shared/rpc-contract/workspaces/worktree-params'
import { getLocalWorktreeCatalogVersion } from '../../../../workspaces/catalog/local-worktree-scan-generation'
import {
  getExplicitWorktreeIdSelector,
  worktreeRemovalTargetHost,
  type RuntimeWorktreeRemovalTarget
} from '../../../workspaces/catalog/runtime-worktree-selection'
import { queueWorkspaceDelete } from '../../../workspaces/lifecycle/workspace-lifecycle-commands'
import { defineMethod, notShared } from '../../core'
import { waitsForWorktreeRemoval } from '../../workspace-client-views/worktree-removal-marker-projection'
import { resolvePairedCallerHostId } from '../pairing/paired-caller-host-id'
import { guardedWorkspaceRemoval } from './guarded-workspace-removal'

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
    const hostId = resolvePairedCallerHostId(
      () => runtime.listRepos(),
      params.worktree,
      params.hostId
    )
    const explicitWorktreeId = getExplicitWorktreeIdSelector(params.worktree)
    const repoId = explicitWorktreeId ? splitWorktreeId(explicitWorktreeId)?.repoId : undefined
    const validateSelection = (target: RuntimeWorktreeRemovalTarget): void => {
      if (params.removalCaller) {
        const conflict = worktreeRemovalCallerConflict(params.removalCaller, {
          ...target,
          hostId: worktreeRemovalTargetHost(target, hostId)
        })
        if (conflict) {
          throw new OrchestrationError(conflict.code, conflict.message, conflict.data)
        }
      }
    }
    const remove = (resolved?: RuntimeWorktreeRemovalTarget) => {
      const selector = resolved ? `id:${resolved.id}` : params.worktree
      const selectedHost = resolved ? worktreeRemovalTargetHost(resolved, hostId) : hostId
      const resolve = async () => {
        if (resolved) {
          return resolved
        }
        const target = await runtime.resolveWorktreeRemovalTarget(
          params.worktree,
          hostId,
          undefined,
          { validateSelection }
        )
        validateSelection(target)
        return target
      }
      return queueWorkspaceDelete(
        runtime,
        selector,
        selectedHost,
        { ...params, validateBeforeQueue: !resolved && Boolean(params.removalCaller) },
        resolve,
        (target, removal) => {
          const targetSelector = `id:${target.id}`
          const options = {
            ...removal,
            resolvedTarget: target,
            waitForBackgroundRemoval:
              params.guardChildWorkers || waitsForWorktreeRemoval(context, params)
          }
          return params.approvedNestedWorktrees
            ? runtime.removeManagedWorktreeWithNested(
                targetSelector,
                params.approvedNestedWorktrees,
                options
              )
            : runtime.removeManagedWorktree(targetSelector, options)
        }
      )
    }
    const result = params.guardChildWorkers
      ? await guardedWorkspaceRemoval(
          context,
          params.worktree,
          hostId,
          params.force === true,
          (_, target) => remove(target),
          validateSelection
        )
      : await remove()
    return {
      removed: result.removing !== true && result.replacementCheckoutAtPath !== true,
      ...result,
      ...(repoId ? { catalogVersion: getLocalWorktreeCatalogVersion(repoId) } : {})
    }
  }
})
