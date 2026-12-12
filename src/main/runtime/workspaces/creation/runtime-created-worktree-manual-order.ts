import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { PersistedUIState } from '../../../../shared/orca-profiles/persisted-ui-state-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  getRepoMainWorktreeId,
  repoCatalogCoversWorktree,
  worktreeIdsEqual
} from '../../../../shared/worktree/id'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import {
  planCreatedWorktreeManualOrder,
  type CreatedWorktreeManualOrderPlan,
  type ManualOrderSiblingRow
} from '../../../../shared/worktree/metadata/created-worktree-manual-order'
import {
  hostWorktreeTargetForRepo,
  readAllWorktreeMetaForHost
} from '../../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'

type RuntimeManualOrderReadStore = Pick<
  RuntimeStore,
  'getAllWorktreeMeta' | 'getAllWorktreeMetaForHost' | 'getAllWorktreeLineage'
> & {
  getUI?: () => Pick<PersistedUIState, 'sortBy'>
}

/** Resolves initial manualOrder for a runtime-managed create (CLI, orchestration, agent launch, mobile)
 * when the caller did not supply an explicit manualOrder and Manual sort is active. */
export function resolveRuntimeCreatedWorktreeManualOrder(args: {
  store: RuntimeManualOrderReadStore
  repo: Repo
  excludeWorktreeId: string
  explicitManualOrder?: number
  isNested: boolean
  now: number
}): CreatedWorktreeManualOrderPlan | undefined {
  if (args.explicitManualOrder !== undefined) {
    return { manualOrder: args.explicitManualOrder, companionUpdates: [] }
  }
  if (args.isNested || args.store.getUI?.()?.sortBy !== 'manual') {
    return undefined
  }
  const hostId = getRepoExecutionHostId(args.repo)
  const metaById = readAllWorktreeMetaForHost(args.store, hostId, args.repo.id)
  const lineageById = args.store.getAllWorktreeLineage?.() ?? {}
  const mainWorktreeId = getRepoMainWorktreeId(args.repo)
  const siblings: ManualOrderSiblingRow[] = []
  for (const [id, meta] of Object.entries(metaById)) {
    if (!repoCatalogCoversWorktree(args.repo, id)) {
      continue
    }
    if (worktreeIdsEqual(id, args.excludeWorktreeId)) {
      continue
    }
    siblings.push({
      id,
      isMainWorktree: worktreeIdsEqual(id, mainWorktreeId),
      isPinned: meta.isPinned,
      isArchived: meta.isArchived,
      manualOrder: meta.manualOrder,
      sortOrder: meta.sortOrder,
      parentWorktreeId: lineageById[id]?.parentWorktreeId
    })
  }
  return planCreatedWorktreeManualOrder({
    siblings,
    now: args.now
  })
}

/** Persists a newly created workspace's metadata with Manual-sort anchor placement and any
 * companion anchor/repo rank updates needed when a numeric gap collapses. */
export function persistRuntimeCreatedWorktreeMeta(
  store: RuntimeManualOrderReadStore & Pick<RuntimeStore, 'setWorktreeMeta'>,
  repo: Repo,
  worktreeId: string,
  request: Pick<RuntimeManagedWorktreeCreateArgs, 'manualOrder' | 'lineage'>,
  now: number,
  meta: Parameters<RuntimeStore['setWorktreeMeta']>[1],
  isNested = Boolean(request.lineage?.parentWorktree || request.lineage?.parentWorkspace)
): WorktreeMeta {
  const plan = resolveRuntimeCreatedWorktreeManualOrder({
    store,
    repo,
    excludeWorktreeId: worktreeId,
    explicitManualOrder: request.manualOrder,
    isNested,
    now
  })
  const persisted = store.setWorktreeMeta(hostWorktreeTargetForRepo(worktreeId, repo), {
    ...meta,
    ...(plan !== undefined ? { manualOrder: plan.manualOrder } : {})
  })
  if (plan) {
    for (const update of plan.companionUpdates) {
      store.setWorktreeMeta(hostWorktreeTargetForRepo(update.worktreeId, repo), {
        manualOrder: update.manualOrder
      })
    }
  }
  return persisted
}
