import {
  projectsHiddenHostsRevision,
  withoutHiddenRepos
} from '#shared/project/catalog/hidden-projects'
import { isWorktreeRetiredByRemoval } from '../../../../shared/worktree/removal/removal-visibility'
import { buildProjectFilterEntries } from '#shared/sidebar-list/sections/project-filter-entries'
import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { ProjectHostSetup } from '../../../../shared/project/project-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import { getDistinctProjectGroups } from '#shared/project/groups/project-groups'
import { folderWorkspaceRepoId } from '#shared/folder-workspaces/folder-workspace-worktree'
import type { Repo } from '../../../../shared/repository/repo-types'
import { indexProjectHostSetupsByProjectId } from '../../../../shared/project/catalog/project-compatibility-host-merge'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo
} from '../../../../shared/sidebar-list/sections/project-section-grouping'
import type { ProjectGroupingModel } from '../../../../shared/sidebar-list/sections/project-section-grouping'
import type { SidebarHostOption } from '../sidebar/worktree-list/controls/sidebar-host-options'
import { translateHostDisplayLabel } from '../../runtime/hosts/display/execution-host-label'
import {
  expandEquivalentExecutionHostIds,
  pickerExecutionHosts
} from '../../../../shared/execution-host/managed-orcad-execution-host'
import { buildPaletteFilterOptionSearchText } from './palette-filter-option-list'

export type PaletteFilterOption = {
  id: string
  label: string
  detail: string
  count: number
  /** Pre-lowercased label+detail so keystroke filtering never re-lowercases. */
  searchText: string
}

function toFilterOption({
  id,
  label,
  detail,
  count,
  searchText
}: {
  id: string
  label: string
  detail: string
  count: number
  searchText?: string
}): PaletteFilterOption {
  return {
    id,
    label,
    detail,
    count,
    searchText: buildPaletteFilterOptionSearchText(
      label,
      searchText ? `${detail} ${searchText}` : detail
    )
  }
}

export type PaletteFilterModel = {
  hosts: readonly PaletteFilterOption[]
  repositories: readonly PaletteFilterOption[]
  /** Repository IDs represented by each project row in the sidebar grouping. */
  repoIdsByProjectKey: ReadonlyMap<string, readonly string[]>
  /** Every execution host that owns a repository ID. */
  hostIdsByRepoId: ReadonlyMap<string, ReadonlySet<ExecutionHostId>>
  /** Same last-row-wins repository index used by the sidebar. */
  repoById: ReadonlyMap<string, Pick<Repo, 'connectionId' | 'executionHostId'>>
  /** The focused runtime host, which host-less repos and worktrees inherit. */
  defaultHostId: ExecutionHostId
  /** Both ids of a merged SSH host, keyed by either; absent ids stand only for themselves. */
  equivalentHostIdsById?: ReadonlyMap<string, readonly ExecutionHostId[]>
}

/** Single-choice axes are hidden, so the Filter menu only exists with two or more of either. */
export function hasPaletteFilterChoices(model: PaletteFilterModel): boolean {
  return model.hosts.length > 1 || model.repositories.length > 1
}

function buildRepoHostIndex(
  repos: readonly Repo[],
  defaultHostId: ExecutionHostId
): Map<string, Set<ExecutionHostId>> {
  const hostIdsByRepoId = new Map<string, Set<ExecutionHostId>>()
  for (const repo of repos) {
    const hostIds = hostIdsByRepoId.get(repo.id) ?? new Set<ExecutionHostId>()
    hostIds.add(
      repo.connectionId || repo.executionHostId ? getRepoExecutionHostId(repo) : defaultHostId
    )
    hostIdsByRepoId.set(repo.id, hostIds)
  }
  return hostIdsByRepoId
}

export function resolveWorktreeFilterHostId(
  worktree: Pick<Worktree, 'repoId' | 'hostId'>,
  repoById: ReadonlyMap<string, Pick<Repo, 'connectionId' | 'executionHostId'>>,
  defaultHostId: ExecutionHostId
): ExecutionHostId {
  return getWorktreeExecutionHostId(worktree, repoById.get(worktree.repoId), defaultHostId)
}

let cachedRepos: { repos: readonly Repo[]; revision: number; listed: readonly Repo[] } | undefined

/** Host visibility can change without replacing the repo array. */
export function listedPaletteRepos(repos: readonly Repo[]) {
  const revision = projectsHiddenHostsRevision()
  if (cachedRepos?.repos !== repos || cachedRepos.revision !== revision) {
    cachedRepos = { repos, revision, listed: withoutHiddenRepos(repos) }
  }
  return cachedRepos.listed
}

/** Picker choices omit hidden checkouts. Host-only searches still match the full project row. */
export function buildPaletteProjectCatalog(
  repos: readonly Repo[],
  listed: readonly Repo[],
  grouping: ProjectGroupingModel
) {
  const index = buildProjectGroupingIndex(grouping)
  const entries = buildProjectFilterEntries(listed, index)
  const listedByKey = new Map(entries.map((entry) => [entry.key, entry.repoIds]))
  const repoById = new Map(repos.map((repo) => [repo.id, repo]))
  const keyByRepoId = new Map<string, string>()
  const repoIdsByProjectKey = new Map<string, string[]>()
  for (const { key, repoIds } of entries) {
    repoIdsByProjectKey.set(key, [...repoIds])
    for (const id of repoIds) {
      keyByRepoId.set(id, key)
    }
  }
  if (listed !== repos) {
    for (const id of repoById.keys()) {
      if (keyByRepoId.has(id)) {
        continue
      }
      const { key } = getProjectGroupingForRepo(id, repoById, index)
      keyByRepoId.set(id, key)
      const ids = repoIdsByProjectKey.get(key) ?? []
      ids.push(id)
      repoIdsByProjectKey.set(key, ids)
    }
  }
  return {
    entries,
    listedByKey,
    repoById,
    repoIdsByProjectKey,
    keyByRepoId,
    listedIds: new Set(listed.map((repo) => repo.id))
  }
}

export type PaletteProjectCatalog = ReturnType<typeof buildPaletteProjectCatalog>

function buildProjectRepoIdsByRepoId(
  projectHostSetups: readonly ProjectHostSetup[]
): Map<string, readonly string[]> {
  const projectRepoIdsByRepoId = new Map<string, readonly string[]>()
  for (const setups of indexProjectHostSetupsByProjectId(projectHostSetups).values()) {
    // Planned setups carry no repo yet, and Settings pages list only setups with one.
    const repoIds = setups.flatMap((setup) => (setup.repoId.trim() ? [setup.repoId] : []))
    for (const repoId of repoIds) {
      projectRepoIdsByRepoId.set(repoId, repoIds)
    }
  }
  return projectRepoIdsByRepoId
}

/** What the per-project Settings filter reads; built apart so worktree activity leaves it untouched. */
export type PaletteSettingsFilterIndex = Pick<
  PaletteFilterModel,
  'hostIdsByRepoId' | 'defaultHostId'
> & {
  /** Repository IDs of every host setup in each repo's project, as one per-project Settings page covers. */
  projectRepoIdsByRepoId: ReadonlyMap<string, readonly string[]>
}

export function buildPaletteSettingsFilterIndex({
  repos,
  projectHostSetups,
  defaultHostId
}: {
  repos: readonly Repo[]
  projectHostSetups: readonly ProjectHostSetup[]
  defaultHostId: ExecutionHostId
}): PaletteSettingsFilterIndex {
  return {
    hostIdsByRepoId: buildRepoHostIndex(repos, defaultHostId),
    projectRepoIdsByRepoId: buildProjectRepoIdsByRepoId(projectHostSetups),
    defaultHostId
  }
}

export function buildPaletteFilterModel({
  repos,
  worktrees,
  hostOptions,
  catalog,
  selectedCounts,
  projectGroups,
  defaultHostId = LOCAL_EXECUTION_HOST_ID
}: {
  repos: readonly Repo[]
  worktrees: readonly Worktree[]
  hostOptions: readonly SidebarHostOption[]
  catalog: PaletteProjectCatalog
  selectedCounts: ReadonlyMap<string, number>
  projectGroups: readonly ProjectGroup[]
  defaultHostId?: ExecutionHostId
}): PaletteFilterModel {
  const { repoById, repoIdsByProjectKey, entries } = catalog
  const hostIdsByRepoId = buildRepoHostIndex(repos, defaultHostId)

  const worktreeCountByHostId = new Map<string, number>()
  const worktreeCountByRepoId = new Map<string, number>()
  for (const worktree of worktrees) {
    if (worktree.isArchived || isWorktreeRetiredByRemoval(worktree)) {
      continue
    }
    const hostId = resolveWorktreeFilterHostId(worktree, repoById, defaultHostId)
    worktreeCountByHostId.set(hostId, (worktreeCountByHostId.get(hostId) ?? 0) + 1)
    worktreeCountByRepoId.set(
      worktree.repoId,
      (worktreeCountByRepoId.get(worktree.repoId) ?? 0) + 1
    )
  }

  // Registry order (local first, then SSH/runtime) matches the sidebar host headers.
  const hostRows = pickerExecutionHosts(hostOptions)
  const hosts = hostRows.map((host) =>
    toFilterOption({
      id: host.id,
      label: translateHostDisplayLabel(host),
      searchText: host.label,
      detail: host.detail,
      count: [host.id, ...(host.aliasHostIds ?? [])].reduce(
        (count, hostId) => count + (worktreeCountByHostId.get(hostId) ?? 0),
        0
      )
    })
  )
  // Why keyed by both ids: a filter saved before a route flip names the id now merged away.
  const equivalentHostIdsById = new Map(
    hostOptions
      .filter((host) => host.aliasHostIds || host.mergedIntoHostId)
      .map((host) => [host.id, expandEquivalentExecutionHostIds(hostOptions, [host.id])] as const)
  )

  const repositories = entries.map(({ key, label, names, paths, repoIds }) => {
    const count = selectedCounts.get(key)
    return toFilterOption({
      id: key,
      label:
        count !== undefined && count < repoIds.length
          ? `${label} (${count}/${repoIds.length})`
          : label,
      detail: paths.length === 1 ? paths[0] : '',
      searchText: [...names, ...paths].join(' '),
      count: repoIds.reduce((total, id) => total + (worktreeCountByRepoId.get(id) ?? 0), 0)
    })
  })
  // Folder rows already use their group's synthetic repo ID; expose the same ID in the picker.
  for (const group of getDistinctProjectGroups(projectGroups)) {
    const id = folderWorkspaceRepoId(group.id)
    const count = worktreeCountByRepoId.get(id) ?? 0
    if (count > 0) {
      repositories.push(
        toFilterOption({ id, label: group.name, detail: group.parentPath ?? '', count })
      )
    }
  }
  repositories.sort(
    (a, b) => b.count - a.count || a.label.localeCompare(b.label) || a.id.localeCompare(b.id)
  )

  return {
    hosts,
    repositories,
    repoIdsByProjectKey,
    hostIdsByRepoId,
    repoById,
    defaultHostId,
    equivalentHostIdsById
  }
}
