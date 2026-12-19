import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { PersistedUIState } from '../../../../shared/orca-profiles/persisted-ui-state-types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getWorktreeSortLabel } from '../../../../shared/sidebar-list/sorting/smart-sort'
import { composeWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import {
  composeWorktreeId,
  getRepoMainWorktreeId,
  repoCatalogCoversWorktree,
  splitWorktreeIdForFilesystem,
  worktreeIdentityKey,
  worktreeIdsEqual
} from '../../../../shared/worktree/id'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import {
  planCreatedWorktreeManualOrder,
  type CreatedWorktreeManualOrderPlan,
  type CreatedWorktreeManualOrderPlacement,
  type ManualOrderRankUpdate,
  type ManualOrderSiblingRow
} from '../../../../shared/worktree/metadata/created-worktree-manual-order'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { mergeWorktree } from '../../../ipc/worktrees/metadata/worktree-metadata-merge'
import {
  hostWorktreeTargetForRepo,
  readAllWorktreeMetaForHost
} from '../../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'

type RuntimeManualOrderReadStore = Partial<
  Pick<RuntimeStore, 'getAllWorktreeMeta' | 'getAllWorktreeMetaForHost' | 'getAllWorktreeLineage'>
> & {
  getUI?: () => Pick<PersistedUIState, 'sortBy'>
}

type RuntimeManualOrderWriteStore = RuntimeManualOrderReadStore &
  Pick<RuntimeStore, 'setWorktreeMeta'> &
  Partial<Pick<RuntimeStore, 'setWorktreeMetaBatch'>>

export type PersistedRuntimeCreatedWorktreeMeta = {
  meta: WorktreeMeta
  companionManualOrderUpdates: readonly ManualOrderRankUpdate[]
}

/** Resolves initial manualOrder for a host-managed create (desktop IPC, paired runtime, CLI,
 * orchestration, agent launch, mobile) against live host metadata when Manual sort applies. */
export function resolveRuntimeCreatedWorktreeManualOrder(args: {
  store: RuntimeManualOrderReadStore
  repo: Repo
  excludeWorktreeId: string
  explicitManualOrder?: number
  manualOrderPlacement?: CreatedWorktreeManualOrderPlacement
  isNested: boolean
  now: number
  gitWorktrees?: readonly GitWorktreeInfo[]
}): CreatedWorktreeManualOrderPlan | undefined {
  if (args.explicitManualOrder !== undefined) {
    return { manualOrder: args.explicitManualOrder, companionUpdates: [] }
  }
  const placementRequested = args.manualOrderPlacement !== undefined
  if (args.isNested) {
    return placementRequested ? { manualOrder: args.now, companionUpdates: [] } : undefined
  }
  if (!placementRequested && args.store.getUI?.()?.sortBy !== 'manual') {
    return undefined
  }
  const hostId = getRepoExecutionHostId(args.repo)
  const metaById =
    args.store.getAllWorktreeMetaForHost || args.store.getAllWorktreeMeta
      ? readAllWorktreeMetaForHost(
          {
            getAllWorktreeMeta: () => args.store.getAllWorktreeMeta?.() ?? {},
            getAllWorktreeMetaForHost: args.store.getAllWorktreeMetaForHost
          },
          hostId,
          args.repo.id
        )
      : {}
  const lineageById = args.store.getAllWorktreeLineage?.() ?? {}
  const mainWorktreeId = getRepoMainWorktreeId(args.repo)
  const excludeKey = worktreeIdentityKey(args.excludeWorktreeId)
  const gitByIdentityKey = args.gitWorktrees
    ? new Map<string, GitWorktreeInfo>(
        args.gitWorktrees
          .filter((git) => !git.isBare)
          .map((git) => [worktreeIdentityKey(composeWorktreeId(args.repo.id, git.path)), git])
      )
    : undefined

  const siblings: ManualOrderSiblingRow[] = []
  let sawMain = false
  for (const [id, meta] of Object.entries(metaById)) {
    if (!repoCatalogCoversWorktree(args.repo, id)) {
      continue
    }
    const idKey = worktreeIdentityKey(id)
    if (idKey === excludeKey) {
      continue
    }
    const isMainWorktree = worktreeIdsEqual(id, mainWorktreeId)
    if (isMainWorktree) {
      sawMain = true
    }
    const rowHostId = meta.hostId ?? hostId
    const git = gitByIdentityKey?.get(idKey)
    const sortLabel = git
      ? getWorktreeSortLabel(mergeWorktree(args.repo.id, git, meta, args.repo.displayName))
      : getWorktreeSortLabel({
          displayName: meta.displayName || (isFolderRepo(args.repo) ? args.repo.displayName : ''),
          path:
            meta.taskFolderRoot || splitWorktreeIdForFilesystem(id)?.worktreePath || args.repo.path,
          id,
          hostId: rowHostId
        })
    siblings.push({
      id,
      isMainWorktree,
      isPinned: meta.isPinned,
      isArchived: meta.isArchived,
      manualOrder: meta.manualOrder,
      sortOrder: meta.sortOrder,
      parentWorktreeId: lineageById[id]?.parentWorktreeId,
      sortLabel,
      sortIdentity: composeWorktreeHostIdentity(rowHostId, id)
    })
  }
  const mainKey = worktreeIdentityKey(mainWorktreeId)
  if (!sawMain && mainKey !== excludeKey) {
    const mainGit = gitByIdentityKey?.get(mainKey)
    if (!gitByIdentityKey || mainGit) {
      siblings.push({
        id: mainWorktreeId,
        isMainWorktree: true,
        sortOrder: 0,
        parentWorktreeId: lineageById[mainWorktreeId]?.parentWorktreeId,
        sortLabel: mainGit
          ? getWorktreeSortLabel(
              mergeWorktree(args.repo.id, mainGit, undefined, args.repo.displayName)
            )
          : getWorktreeSortLabel({
              displayName: args.repo.displayName,
              path: args.repo.path,
              id: mainWorktreeId,
              hostId
            }),
        sortIdentity: composeWorktreeHostIdentity(hostId, mainWorktreeId)
      })
    }
  }
  return planCreatedWorktreeManualOrder({
    siblings,
    anchorWorktreeId: args.manualOrderPlacement?.anchorWorktreeId,
    now: args.now
  })
}

/** Persists a newly created workspace's metadata with Manual-sort anchor placement and any
 * companion anchor/repo rank updates atomically against the host's live store state. */
export function persistRuntimeCreatedWorktreeMeta(
  store: RuntimeManualOrderWriteStore,
  repo: Repo,
  worktreeId: string,
  request: Pick<
    RuntimeManagedWorktreeCreateArgs,
    'manualOrder' | 'manualOrderPlacement' | 'lineage'
  >,
  now: number,
  meta: Parameters<RuntimeStore['setWorktreeMeta']>[1],
  isNested = Boolean(request.lineage?.parentWorktree || request.lineage?.parentWorkspace),
  gitWorktrees?: readonly GitWorktreeInfo[]
): PersistedRuntimeCreatedWorktreeMeta {
  const plan = resolveRuntimeCreatedWorktreeManualOrder({
    store,
    repo,
    excludeWorktreeId: worktreeId,
    explicitManualOrder: request.manualOrder,
    manualOrderPlacement: request.manualOrderPlacement,
    isNested,
    now,
    gitWorktrees
  })
  const persisted = store.setWorktreeMeta(hostWorktreeTargetForRepo(worktreeId, repo), {
    ...meta,
    ...(plan !== undefined ? { manualOrder: plan.manualOrder } : {})
  })
  const companionManualOrderUpdates = plan?.companionUpdates ?? []
  if (companionManualOrderUpdates.length > 0) {
    if (store.setWorktreeMetaBatch) {
      store.setWorktreeMetaBatch(
        companionManualOrderUpdates.map((update) => ({
          target: hostWorktreeTargetForRepo(update.worktreeId, repo),
          meta: { manualOrder: update.manualOrder }
        }))
      )
    } else {
      for (const update of companionManualOrderUpdates) {
        store.setWorktreeMeta(hostWorktreeTargetForRepo(update.worktreeId, repo), {
          manualOrder: update.manualOrder
        })
      }
    }
  }
  return { meta: persisted, companionManualOrderUpdates }
}
