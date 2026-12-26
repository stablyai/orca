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
import { mergeWorktree } from '../../../workspaces/catalog/worktree-metadata-merge'
import {
  hostWorktreeTargetForRepo,
  readAllWorktreeMetaForHost
} from '../../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'

type RuntimeManualOrderReadStore = Partial<
  Pick<
    RuntimeStore,
    'getAllWorktreeMeta' | 'getAllWorktreeMetaForHost' | 'getAllWorktreeLineage' | 'getSettings'
  >
> & {
  getUI?: () => Pick<PersistedUIState, 'sortBy'>
}

type RuntimeManualOrderWriteStore = RuntimeManualOrderReadStore &
  Pick<RuntimeStore, 'setWorktreeMeta'> &
  Partial<Pick<RuntimeStore, 'setWorktreeMetaBatch' | 'removeWorktreeMeta'>>

export type PersistedRuntimeCreatedWorktreeMeta = {
  meta: WorktreeMeta
  companionManualOrderUpdates: readonly ManualOrderRankUpdate[]
}

function readRuntimeMetaById(
  store: RuntimeManualOrderReadStore,
  hostId: ReturnType<typeof getRepoExecutionHostId>,
  repoId: string
): Record<string, WorktreeMeta> {
  const getAllWorktreeMetaForHost = store.getAllWorktreeMetaForHost
  if (!getAllWorktreeMetaForHost && !store.getAllWorktreeMeta) {
    return {}
  }
  return readAllWorktreeMetaForHost(
    {
      getAllWorktreeMeta: () => store.getAllWorktreeMeta?.() ?? {},
      ...(getAllWorktreeMetaForHost
        ? {
            getAllWorktreeMetaForHost: (targetHostId, targetRepoId) =>
              getAllWorktreeMetaForHost.call(store, targetHostId, targetRepoId)
          }
        : {})
    },
    hostId,
    repoId
  )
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
  const metaById = readRuntimeMetaById(args.store, hostId, args.repo.id)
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
    now: args.now,
    showPinnedWorktreesInGroups: args.store.getSettings?.().showPinnedWorktreesInGroups === true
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
  const companionManualOrderUpdates = plan?.companionUpdates ?? []
  const newTarget = hostWorktreeTargetForRepo(worktreeId, repo)
  const newMeta = {
    ...meta,
    ...(plan !== undefined ? { manualOrder: plan.manualOrder } : {})
  }
  if (companionManualOrderUpdates.length === 0) {
    const persisted = store.setWorktreeMeta(newTarget, newMeta)
    return { meta: persisted, companionManualOrderUpdates }
  }

  const hostId = getRepoExecutionHostId(repo)
  const metaByKey = new Map<string, WorktreeMeta>()
  for (const [id, entry] of Object.entries(readRuntimeMetaById(store, hostId, repo.id))) {
    metaByKey.set(worktreeIdentityKey(id), entry)
  }
  const companionEntries = companionManualOrderUpdates.map((update) => {
    const existing = metaByKey.get(worktreeIdentityKey(update.worktreeId))
    const instanceId = existing?.instanceId
    return {
      target: hostWorktreeTargetForRepo(update.worktreeId, repo),
      previousManualOrder: existing?.manualOrder,
      instanceId,
      meta: {
        manualOrder: update.manualOrder,
        ...(instanceId ? { instanceId } : {})
      }
    }
  })

  // Write companion ranks first and roll back any applied ranks if a later write fails, so a
  // failed create never leaves partial companion ranks or an orphaned new metadata row.
  const rollbackCompanions = (entries: readonly (typeof companionEntries)[number][]) => {
    const restoreEntries = entries.map((entry) => ({
      target: entry.target,
      meta: {
        manualOrder: entry.previousManualOrder,
        ...(entry.instanceId ? { instanceId: entry.instanceId } : {})
      }
    }))
    if (store.setWorktreeMetaBatch) {
      try {
        store.setWorktreeMetaBatch(restoreEntries)
        return
      } catch {
        // Fall through to best-effort per-row rollback when batch restore cannot run.
      }
    }
    for (let index = restoreEntries.length - 1; index >= 0; index -= 1) {
      try {
        store.setWorktreeMeta(restoreEntries[index]!.target, restoreEntries[index]!.meta)
      } catch {
        // Best-effort rollback for remaining companions.
      }
    }
  }

  if (store.setWorktreeMetaBatch) {
    try {
      const results = store.setWorktreeMetaBatch([
        ...companionEntries.map(({ target, meta: entryMeta }) => ({ target, meta: entryMeta })),
        { target: newTarget, meta: newMeta }
      ])
      return { meta: results.at(-1)!, companionManualOrderUpdates }
    } catch (error) {
      rollbackCompanions(companionEntries)
      throw error
    }
  }

  const appliedCompanions: (typeof companionEntries)[number][] = []
  try {
    for (const entry of companionEntries) {
      store.setWorktreeMeta(entry.target, entry.meta)
      appliedCompanions.push(entry)
    }
    const persisted = store.setWorktreeMeta(newTarget, newMeta)
    return { meta: persisted, companionManualOrderUpdates }
  } catch (error) {
    rollbackCompanions(appliedCompanions)
    throw error
  }
}
