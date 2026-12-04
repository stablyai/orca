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
import type {
  ScopedRemovalLineage,
  ScopedWorktreeOwner
} from '../catalog/scoped-worktree-row-resolution'
import {
  resolveWorktreeRemovalMetadata,
  resolveWorktreeRemovalRepoOwner,
  selectWorktreeRemovalOwner,
  type WorktreeRemovalRepoOwner
} from '../../../workspaces/removal/worktree-removal-repo-owner'

type RemovalSelection = {
  selector: string
  store: RuntimeStore | null
  resolveWorktree: (
    selector: string,
    hostId?: ExecutionHostId,
    skipScoped?: boolean
  ) => Promise<ResolvedWorktree>
  resolveExplicitWorktreeIdScoped: (
    worktreeId: string,
    hostId?: ExecutionHostId,
    deferRemovalLineage?: ScopedRemovalLineage,
    owner?: ScopedWorktreeOwner
  ) => Promise<ResolvedWorktree | null>
  requiredHostId?: ExecutionHostId
  guard?: { deferLineage: ScopedRemovalLineage; catalogGeneration: () => number }
}

function readOwner(
  store: RuntimeStore | null,
  repoId: string,
  hostId?: ExecutionHostId
): WorktreeRemovalRepoOwner {
  return store ? resolveWorktreeRemovalRepoOwner(store, repoId, hostId) : { kind: 'missing' }
}

async function resolveSelectedWorktree(
  args: RemovalSelection
): Promise<RuntimeWorktreeRemovalTarget> {
  const { selector, store, guard, requiredHostId } = args
  const exactTarget = parseExactWorktreeIdSelector(selector)
  const scoped =
    exactTarget && (getExplicitWorktreeIdSelector(selector) || (!guard && requiredHostId))
  let owner = scoped ? readOwner(store, exactTarget.repoId, requiredHostId) : undefined
  if (requiredHostId && owner?.kind === 'ambiguous') {
    throw new Error('selector_ambiguous')
  }
  try {
    const worktree =
      scoped && owner?.kind === 'resolved'
        ? await args.resolveExplicitWorktreeIdScoped(
            exactTarget.id,
            getRepoExecutionHostId(owner.repo),
            guard?.deferLineage,
            owner
          )
        : scoped && requiredHostId
          ? null
          : await resolveCatalogWorktree(args, owner, (resolved) => {
              owner = resolved
            })
    if (!worktree) {
      throw new Error('selector_not_found')
    }
    return {
      id: worktree.id,
      repoId: worktree.repoId,
      path: worktree.path,
      owner,
      instanceId: worktree.instanceId,
      registered: worktree,
      ...(worktree.pushTarget ? { pushTarget: worktree.pushTarget } : {})
    }
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'selector_not_found') {
      throw error
    }
    const meta = exactTarget ? store?.getWorktreeMeta(exactTarget.id) : undefined
    if (!exactTarget || !meta || (requiredHostId !== undefined && meta.hostId !== requiredHostId)) {
      throw error
    }
    return {
      ...exactTarget,
      owner: owner ?? readOwner(store, exactTarget.repoId, requiredHostId),
      instanceId: meta.instanceId,
      ...(meta.pushTarget ? { pushTarget: meta.pushTarget } : {})
    }
  }
}

async function resolveCatalogWorktree(
  args: RemovalSelection,
  scopedOwner: WorktreeRemovalRepoOwner | undefined,
  setOwner: (owner: WorktreeRemovalRepoOwner) => void
): Promise<ResolvedWorktree> {
  const { selector, store, guard, requiredHostId } = args
  const generation = guard?.catalogGeneration()
  const inventoryRevision = getWorktreeScanMutationRevision()
  const lineageRevision = guard && store && worktreeLineageRevision(store)
  const worktree = await args.resolveWorktree(selector, requiredHostId, scopedOwner !== undefined)
  const hostId = worktree.hostId ?? requiredHostId
  const owner =
    scopedOwner?.kind === 'ambiguous'
      ? selectWorktreeRemovalOwner(scopedOwner.owners, hostId)
      : (scopedOwner ?? readOwner(store, worktree.repoId, hostId))
  setOwner(owner)
  if (!guard) {
    return worktree
  }
  if (!hostId) {
    throw new Error('worktree.rm could not resolve the workspace host')
  }
  // The catalog already projected this checkout. Refresh only its scoped row if inventory or lineage changed.
  guard.deferLineage(async () =>
    generation === guard.catalogGeneration() &&
    inventoryRevision === getWorktreeScanMutationRevision() &&
    lineageRevision === (store && worktreeLineageRevision(store))
      ? worktree
      : owner.kind === 'resolved'
        ? args.resolveExplicitWorktreeIdScoped(worktree.id, hostId, undefined, owner)
        : null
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
  const repo = target.owner?.kind === 'resolved' ? target.owner.repo : undefined
  if (!repo || getRepoExecutionHostId(repo) !== hostId || isFolderRepo(repo)) {
    return target
  }
  const options = getLocalProjectWorktreeGitOptions(args.store, repo)
  return { ...target, checkoutGuard: await captureAcceptedCheckoutGuard(target.path, options) }
}

/** Cleanup and approved nested deletion already selected these rows before asking to remove them. */
export function worktreeRemovalTargetFromKnownCheckout(
  store: RuntimeStore,
  target: Pick<RuntimeWorktreeRemovalTarget, 'id' | 'repoId' | 'path'>,
  owner: WorktreeRemovalRepoOwner | undefined,
  hostId: ExecutionHostId
): RuntimeWorktreeRemovalTarget {
  const meta = resolveWorktreeRemovalMetadata(
    store,
    target.repoId,
    target.id,
    hostId,
    owner?.kind === 'resolved' ? owner.ownerCount : undefined
  )
  return { ...target, owner, instanceId: meta?.instanceId, pushTarget: meta?.pushTarget }
}
