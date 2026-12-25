import { isThreadHomeGroup } from '../../repositories/thread-home'
/** Client listings hide retained SSH/WSL source rows kept for downgrades; internal routing, selectors and migration use the full store. */
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  parseExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { buildFolderHostGroupIndex } from '../../../../shared/folder-workspaces/folder-host-group-index'
import { resolveQualifiedFolderWorkspaceResult } from '../../../../shared/folder-workspaces/folder-workspace-execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  createRepoRowExecutionHostLookup,
  resolveWorktreeExecutionHost
} from '../../../../shared/execution-host/worktree-execution-host-resolution'
import type { ProjectHostSetup } from '../../../../shared/project/project-types'
import {
  appUserDataPath,
  hiddenRetainedSourceTargetIds,
  visibleFolderWorkspace,
  visibleFolderWorkspaces,
  visibleProjectCatalog,
  visibleProjectGroups,
  visibleProjectHostSetups,
  visibleRepos
} from '../../../persistence/migrating-orcad-catalog/source/catalog/orcad-source-visibility'
import { repoBelongsToAnyOrcadSource } from '../../../persistence/migrating-orcad-catalog/source/catalog/orcad-source-ownership'
import { botsRootFolder, isBotsProjectGroup } from '../../../bots/workspaces/bot-home'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { folderCatalogOf, type FolderCatalog } from './workspace-selector-candidates'

type CatalogSource = Pick<
  RuntimeStore,
  | 'getRepos'
  | 'getProjectGroups'
  | 'getProjectGroup'
  | 'getFolderWorkspace'
  | 'getFolderWorkspaces'
  | 'getSshTargets'
  | 'getProjectHostSetups'
>

// Headless orcad has no SSH targets, so nothing of its own is ever a retained source.
function catalogStore(store: CatalogSource) {
  return {
    getRepos: () => store.getRepos(),
    getProjectGroups: () => store.getProjectGroups(),
    getFolderWorkspace: (id: string) => store.getFolderWorkspace?.(id),
    getProjectGroup: (id: string) => store.getProjectGroup(id),
    getFolderWorkspaces: () => store.getFolderWorkspaces?.() ?? [],
    getSshTargets: () => store.getSshTargets?.() ?? [],
    getProjectHostSetups: () => store.getProjectHostSetups()
  }
}

export function runtimeVisibleRepos(store: CatalogSource | null): Repo[] {
  return store ? visibleRepos(catalogStore(store)) : []
}

export function runtimeVisibleProjectGroups(store: CatalogSource | null): ProjectGroup[] {
  if (!store) {
    return []
  }
  const botsRoot = botsRootFolder()
  return visibleProjectGroups(catalogStore(store)).filter(
    (group) => !isBotsProjectGroup(group, botsRoot) && !isThreadHomeGroup(group)
  )
}

export function runtimeVisibleProjectHostSetups(store: CatalogSource | null): ProjectHostSetup[] {
  return store ? visibleProjectHostSetups(catalogStore(store)) : []
}

export function runtimeHiddenRetainedSourceTargetIds(store: CatalogSource | null): string[] {
  return store ? hiddenRetainedSourceTargetIds(appUserDataPath, store.getSshTargets?.() ?? []) : []
}

export function runtimeVisibleProjectCatalog(
  store: CatalogSource | null,
  precomputedHiddenTargets?: readonly string[]
): { repos: Repo[]; projectGroups: ProjectGroup[]; setups: ProjectHostSetup[] } {
  if (!store) {
    return { repos: [], projectGroups: [], setups: [] }
  }
  const catalog = visibleProjectCatalog(
    catalogStore(store),
    appUserDataPath,
    precomputedHiddenTargets
  )
  const botsRoot = botsRootFolder()
  return {
    repos: catalog.repos,
    projectGroups: catalog.projectGroups.filter(
      (group) => !isBotsProjectGroup(group, botsRoot) && !isThreadHomeGroup(group)
    ),
    setups: catalog.setups
  }
}

export function runtimeVisibleFolderWorkspaces(store: CatalogSource | null): FolderWorkspace[] {
  return store ? visibleFolderWorkspaces(catalogStore(store)) : []
}

export function runtimeVisibleFolderWorkspace(
  store: CatalogSource | null,
  folderWorkspaceId: string
): FolderWorkspace | null {
  return store ? visibleFolderWorkspace(catalogStore(store), folderWorkspaceId) : null
}

export type RuntimeHiddenRepos = {
  readonly size: number
  hasRepo: (repo: Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>) => boolean
  hasWorktree: (worktree: { repoId: string; hostId?: string | null }) => boolean
}

const NOTHING_HIDDEN: RuntimeHiddenRepos = {
  size: 0,
  hasRepo: () => false,
  hasWorktree: () => false
}

const repoRowKey = (repoId: string, hostId: ExecutionHostId): string => `${hostId}\0${repoId}`

const keyOfRepo = (repo: Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>): string =>
  repoRowKey(repo.id, getRepoExecutionHostId(repo))

function buildHiddenRepos(all: Repo[], hiddenKeys: Set<string>): RuntimeHiddenRepos {
  if (hiddenKeys.size === 0) {
    return NOTHING_HIDDEN
  }
  const lookup = createRepoRowExecutionHostLookup(all)
  const hasRepo = (repo: Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>): boolean =>
    hiddenKeys.has(keyOfRepo(repo))
  return {
    size: hiddenKeys.size,
    hasRepo,
    hasWorktree: (worktree) => {
      const resolution = resolveWorktreeExecutionHost(lookup, worktree)
      if (resolution.kind === 'resolved') {
        return hiddenKeys.has(repoRowKey(worktree.repoId, resolution.hostId))
      }
      // No single owning host: hidden only when every row carrying the id is.
      const rows = all.filter((repo) => repo.id === worktree.repoId)
      return rows.length > 0 && rows.every(hasRepo)
    }
  }
}

/** Hidden repo rows are host-qualified: the same repo id may remain visible on another host. */
export function runtimeHiddenRepos(store: CatalogSource | null): RuntimeHiddenRepos {
  if (!store) {
    return NOTHING_HIDDEN
  }
  const all = store.getRepos()
  const visible = runtimeVisibleRepos(store)
  if (visible.length === all.length) {
    return NOTHING_HIDDEN
  }
  const visibleKeys = new Set(visible.map(keyOfRepo))
  return buildHiddenRepos(all, new Set(all.map(keyOfRepo).filter((key) => !visibleKeys.has(key))))
}

/** Excludes only retained orcad SSH source rows so WSL-move guards keep their own behavior. */
export function runtimeHiddenOrcadSourceRepos(store: CatalogSource | null): RuntimeHiddenRepos {
  const hiddenIds = runtimeHiddenRetainedSourceTargetIds(store)
  if (!store || hiddenIds.length === 0) {
    return NOTHING_HIDDEN
  }
  const hiddenTargets = new Set(hiddenIds)
  const all = store.getRepos()
  const hiddenKeys = new Set(
    all.filter((repo) => repoBelongsToAnyOrcadSource(repo, hiddenTargets)).map(keyOfRepo)
  )
  return buildHiddenRepos(all, hiddenKeys)
}

export function filterVisibleOrcadWorktrees<T extends { repoId: string; hostId?: string | null }>(
  store: CatalogSource | null,
  worktrees: T[]
): T[] {
  if (worktrees.length === 0) {
    return worktrees
  }
  const hidden = runtimeHiddenOrcadSourceRepos(store)
  return hidden.size === 0
    ? worktrees
    : worktrees.filter((worktree) => !hidden.hasWorktree(worktree))
}

export function filterOrcadWorktreesForSelector<
  T extends { repoId: string; hostId?: string | null }
>(store: CatalogSource | null, worktrees: T[], excludeHiddenOrcadSources?: boolean): T[] {
  return excludeHiddenOrcadSources ? filterVisibleOrcadWorktrees(store, worktrees) : worktrees
}

/** Filters hidden retained orcad folders while keeping full groups/repos for host derivation. */
export function visibleOrcadFolderCatalogOf(store: CatalogSource | null): FolderCatalog {
  const catalog = folderCatalogOf(store)
  const hiddenIds = runtimeHiddenRetainedSourceTargetIds(store)
  if (hiddenIds.length === 0 || catalog.folderWorkspaces.length === 0) {
    return catalog
  }
  const hiddenTargets = new Set(hiddenIds)
  const groupIndex = buildFolderHostGroupIndex(catalog.projectGroups ?? [])
  const folderWorkspaces = catalog.folderWorkspaces.filter((folder) => {
    const groupConnection = groupIndex.byId.get(folder.projectGroupId)?.at(-1)?.connectionId ?? null
    const connection = folder.connectionId ?? groupConnection
    if (connection !== null && hiddenTargets.has(connection)) {
      return false
    }
    const result = resolveQualifiedFolderWorkspaceResult(
      { ...catalog, folderWorkspaces: [folder] },
      folder.id,
      undefined,
      groupIndex
    )
    if (result.kind === 'selected') {
      const host = parseExecutionHostId(result.value.hostId)
      if (host?.kind === 'ssh' && hiddenTargets.has(host.targetId)) {
        return false
      }
    }
    return true
  })
  return { ...catalog, groupIndex, folderWorkspaces }
}

export function folderCatalogForSelector(
  store: CatalogSource | null,
  excludeHiddenOrcadSources?: boolean
): FolderCatalog {
  return excludeHiddenOrcadSources ? visibleOrcadFolderCatalogOf(store) : folderCatalogOf(store)
}

export function orcadSelector(
  store: CatalogSource | null,
  options?: { excludeHiddenOrcadSources?: boolean }
) {
  const exclude = options?.excludeHiddenOrcadSources
  return {
    keep: <T extends { repoId: string; hostId?: string | null }>(rows: T[]) =>
      filterOrcadWorktreesForSelector(store, rows, exclude),
    catalog: () => folderCatalogForSelector(store, exclude)
  }
}

function folderHostId(folder: FolderWorkspace): ExecutionHostId | null {
  if (folder.executionHostId) {
    return folder.executionHostId
  }
  return folder.connectionId ? toSshExecutionHostId(folder.connectionId) : null
}

/** Exclude hosts known only through hidden rows from not-covered listings, or clients would be directed to intentionally hidden sources. */
export function runtimeHiddenHostIds(store: CatalogSource | null): ReadonlySet<ExecutionHostId> {
  const hiddenRepos = runtimeHiddenRepos(store)
  if (!store) {
    return new Set()
  }
  const folders = store.getFolderWorkspaces?.() ?? []
  const visibleFolders = runtimeVisibleFolderWorkspaces(store)
  if (hiddenRepos.size === 0 && visibleFolders.length === folders.length) {
    return new Set()
  }
  const visibleFolderIds = new Set(visibleFolders.map((folder) => folder.id))
  const hidden = new Set<ExecutionHostId>()
  const shown = new Set<ExecutionHostId>()
  const note = (hostId: ExecutionHostId | null, isHidden: boolean): void => {
    if (hostId && isHidden) {
      hidden.add(hostId)
    } else if (hostId) {
      shown.add(hostId)
    }
  }
  for (const repo of store.getRepos()) {
    note(getRepoExecutionHostId(repo), hiddenRepos.hasRepo(repo))
  }
  for (const folder of folders) {
    note(folderHostId(folder), !visibleFolderIds.has(folder.id))
  }
  // This machine always stays listed, even if a WSL move took every local project.
  return new Set(
    [...hidden].filter((hostId) => !shown.has(hostId) && hostId !== LOCAL_EXECUTION_HOST_ID)
  )
}

export function withoutHiddenHosts(
  hostIds: Iterable<ExecutionHostId>,
  hidden: ReadonlySet<ExecutionHostId>
): ExecutionHostId[] {
  return [...hostIds].filter((hostId) => !hidden.has(hostId))
}
