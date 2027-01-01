import { isWorktreeRetiredByRemoval } from '../../../../shared/worktree/removal/removal-visibility'
import type { ProjectGroupingSettings } from '../../../../shared/project/grouping/project-grouping-settings'
import {
  getRepoDisplayLabelKey,
  getRepoDisplayLabelsByPath
} from '../../../../shared/repository/appearance/repo-display-labels'
import {
  getRepoExecutionHostIdOrDefault,
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Project, ProjectHostSetup } from '../../../../shared/project/project-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import { getDistinctProjectGroups } from '#shared/project/groups/project-groups'
import { folderWorkspaceRepoId } from '#shared/folder-workspaces/folder-workspace-worktree'
import type { Repo } from '../../../../shared/repository/repo-types'
import { withoutHiddenRepos } from '../../../../shared/project/catalog/hidden-projects'
import { indexProjectHostSetupsByProjectId } from '../../../../shared/project/catalog/project-compatibility-host-merge'
import type { Worktree } from '../../../../shared/worktree/types'
import { getRepoHostIdentityForParts } from '#shared/repository/repo-host-identity'
import { getPaletteWorktreeExecutionHostId } from '@/lib/workspace/search/palette-repo-resolution'
import { buildPaletteProjectTargets } from './palette-project-targets'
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
  /** Only repo IDs that would otherwise combine unrelated projects. */
  splitRepoIds: ReadonlySet<string>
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
    hostIds.add(getRepoExecutionHostIdOrDefault(repo, defaultHostId))
    hostIdsByRepoId.set(repo.id, hostIds)
  }
  return hostIdsByRepoId
}

export function resolveWorktreeFilterHostId(
  worktree: Pick<Worktree, 'repoId' | 'hostId'>,
  model: Pick<PaletteFilterModel, 'repoById' | 'defaultHostId' | 'splitRepoIds'>
): ExecutionHostId {
  const repo = model.splitRepoIds.has(worktree.repoId)
    ? undefined
    : model.repoById.get(worktree.repoId)
  return getWorktreeExecutionHostId(worktree, repo, model.defaultHostId)
}

type PaletteRepoFilterIndex = Pick<PaletteFilterModel, 'splitRepoIds' | 'defaultHostId'>

export function paletteRepoFilterId(
  repo: Pick<Repo, 'id' | 'executionHostId' | 'connectionId'>,
  model: PaletteRepoFilterIndex
): string {
  return model.splitRepoIds.has(repo.id)
    ? getRepoHostIdentityForParts(
        repo.id,
        getRepoExecutionHostIdOrDefault(repo, model.defaultHostId)
      )
    : repo.id
}

export type PaletteFilterWorktree = Pick<
  Worktree,
  'repoId' | 'id' | 'hostId' | 'runtimeOwnerEnvironmentId'
>

export function paletteWorktreeRepoFilterId(
  worktree: PaletteFilterWorktree,
  model: PaletteRepoFilterIndex
): string {
  return model.splitRepoIds.has(worktree.repoId)
    ? getRepoHostIdentityForParts(
        worktree.repoId,
        getPaletteWorktreeExecutionHostId(worktree) ?? model.defaultHostId
      )
    : worktree.repoId
}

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
  projects,
  projectHostSetups,
  projectGroups,
  groupingSettings,
  defaultHostId = LOCAL_EXECUTION_HOST_ID
}: {
  repos: readonly Repo[]
  worktrees: readonly Worktree[]
  hostOptions: readonly SidebarHostOption[]
  projects: readonly Project[]
  projectHostSetups: readonly ProjectHostSetup[]
  projectGroups: readonly ProjectGroup[]
  groupingSettings?: ProjectGroupingSettings
  defaultHostId?: ExecutionHostId
}): PaletteFilterModel {
  const { repoById, targetsByRepoId, splitRepoIds } = buildPaletteProjectTargets(
    repos,
    { projects, projectHostSetups, groupingSettings },
    defaultHostId
  )
  const targets = [...targetsByRepoId.values()].flat()
  const hostIdsByRepoId = buildRepoHostIndex(repos, defaultHostId)
  const repoIdsByProjectKey = new Map<string, string[]>()
  for (const { repo, filterId, key } of targets) {
    const ids = repoIdsByProjectKey.get(key) ?? []
    ids.push(filterId)
    repoIdsByProjectKey.set(key, ids)
    if (splitRepoIds.has(repo.id)) {
      hostIdsByRepoId.set(filterId, new Set([getRepoExecutionHostIdOrDefault(repo, defaultHostId)]))
    }
  }

  const index = { repoById, defaultHostId, splitRepoIds }
  const worktreeCountByHostId = new Map<string, number>()
  const worktreeCountByRepoId = new Map<string, number>()
  for (const worktree of worktrees) {
    if (worktree.isArchived || isWorktreeRetiredByRemoval(worktree)) {
      continue
    }
    const hostId = resolveWorktreeFilterHostId(worktree, index)
    const filterId = paletteWorktreeRepoFilterId(worktree, index)
    worktreeCountByHostId.set(hostId, (worktreeCountByHostId.get(hostId) ?? 0) + 1)
    worktreeCountByRepoId.set(filterId, (worktreeCountByRepoId.get(filterId) ?? 0) + 1)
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

  // Keep repository IDs aligned with the sidebar; project grouping remains a row concern.
  const repositoryLabels = getRepoDisplayLabelsByPath(targets.map(({ repo }) => repo))
  const listedRepoIds = new Set(
    withoutHiddenRepos(repos).map((repo) => paletteRepoFilterId(repo, index))
  )
  const repositories = targets
    .filter(({ filterId }) => listedRepoIds.has(filterId))
    .map(({ repo, filterId }) =>
      toFilterOption({
        id: filterId,
        label: repositoryLabels.get(getRepoDisplayLabelKey(repo)) ?? repo.displayName,
        detail: repo.path,
        count: worktreeCountByRepoId.get(filterId) ?? 0
      })
    )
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
    splitRepoIds,
    hostIdsByRepoId,
    repoById,
    defaultHostId,
    equivalentHostIdsById
  }
}
