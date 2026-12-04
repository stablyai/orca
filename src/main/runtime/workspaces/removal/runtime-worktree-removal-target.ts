import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  getExplicitWorktreeIdSelector,
  parseExactWorktreeIdSelector,
  type RuntimeWorktreeRemovalTarget
} from '../catalog/runtime-worktree-selection'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { worktreeLineageRevision } from '../../../ipc/worktrees/metadata/worktree-lineage-revision'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { captureAcceptedCheckoutGuard } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { getWorktreeScanMutationRevision } from '../../../workspaces/catalog/local-worktree-scan-generation'
import type { ScopedRemovalLineage } from '../catalog/scoped-worktree-row-resolution'

type RemovalSelection = {
  selector: string
  store: RuntimeStore | null
  resolveWorktree: (selector: string, hostId?: ExecutionHostId) => Promise<ResolvedWorktree>
  resolveExplicitWorktreeIdScoped: (
    worktreeId: string,
    hostId?: ExecutionHostId,
    deferRemovalLineage?: ScopedRemovalLineage
  ) => Promise<ResolvedWorktree | null>
  requiredHostId?: ExecutionHostId
  guard?: { deferLineage: ScopedRemovalLineage; catalogGeneration: () => number }
}

async function resolveSelectedWorktree(
  args: RemovalSelection
): Promise<RuntimeWorktreeRemovalTarget> {
  const { selector, store, guard, requiredHostId } = args
  const exactTarget = parseExactWorktreeIdSelector(selector)
  try {
    const worktree =
      exactTarget && requiredHostId && (!guard || getExplicitWorktreeIdSelector(selector))
        ? await args.resolveExplicitWorktreeIdScoped(
            exactTarget.id,
            requiredHostId,
            guard?.deferLineage
          )
        : await resolveCatalogWorktree(args)
    if (!worktree) {
      throw new Error('selector_not_found')
    }
    return {
      id: worktree.id,
      repoId: worktree.repoId,
      path: worktree.path,
      instanceId: worktree.instanceId,
      registered: worktree,
      ...(worktree.pushTarget ? { pushTarget: worktree.pushTarget } : {})
    }
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'selector_not_found') {
      throw error
    }
    const target = exactTarget
    const meta = target ? store?.getWorktreeMeta(target.id) : undefined
    if (
      !target ||
      !meta ||
      (args.requiredHostId !== undefined && meta.hostId !== args.requiredHostId)
    ) {
      throw error
    }
    return {
      ...target,
      instanceId: meta.instanceId,
      ...(meta.pushTarget ? { pushTarget: meta.pushTarget } : {})
    }
  }
}

async function resolveCatalogWorktree(args: RemovalSelection): Promise<ResolvedWorktree> {
  const { selector, store, guard, requiredHostId } = args
  if (!guard) {
    return args.resolveWorktree(selector)
  }
  const generation = guard.catalogGeneration()
  const inventoryRevision = getWorktreeScanMutationRevision()
  const lineageRevision = store && worktreeLineageRevision(store)
  const worktree = await args.resolveWorktree(selector, requiredHostId)
  const hostId = worktree.hostId ?? requiredHostId
  if (!hostId) {
    throw new Error('worktree.rm could not resolve the workspace host')
  }
  // The catalog already projected this checkout. Refresh only its scoped row if inventory or lineage changed.
  guard.deferLineage(async () =>
    generation === guard.catalogGeneration() &&
    inventoryRevision === getWorktreeScanMutationRevision() &&
    lineageRevision === (store && worktreeLineageRevision(store))
      ? worktree
      : args.resolveExplicitWorktreeIdScoped(worktree.id, hostId)
  )
  return worktree
}

export async function resolveRuntimeWorktreeRemovalTarget(
  args: RemovalSelection
): Promise<RuntimeWorktreeRemovalTarget> {
  const target = await resolveSelectedWorktree(args)
  if (!args.guard || !args.store) {
    return target
  }
  const hostId = target.registered?.hostId ?? args.requiredHostId
  if (hostId !== LOCAL_EXECUTION_HOST_ID || target.registered?.git.isMainWorktree) {
    return target
  }
  const repo =
    args.store.getRepoForHost?.(target.repoId, hostId) ?? args.store.getRepo(target.repoId)
  if (!repo || getRepoExecutionHostId(repo) !== hostId || isFolderRepo(repo)) {
    return target
  }
  const options = getLocalProjectWorktreeGitOptions(args.store, repo)
  return { ...target, checkoutGuard: await captureAcceptedCheckoutGuard(target.path, options) }
}
