import { isWorktreeRetiredByRemoval } from '../../../../shared/worktree/removal/removal-visibility'
import type { ProjectGroupingSettings } from '../../../../shared/project/grouping/project-grouping-settings'
import {
  getRepoDisplayLabelKey,
  getRepoDisplayLabelsByPath
} from '../../../../shared/repository/appearance/repo-display-labels'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Project, ProjectHostSetup } from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { withoutHiddenRepos } from '../../../../shared/project/catalog/hidden-projects'
import { indexProjectHostSetupsByProjectId } from '../../../../shared/project/catalog/project-compatibility-host-merge'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts
} from '#shared/repository/repo-host-identity'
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
  /** Host-scoped repository keys represented by each project row in the sidebar grouping. */
  repoKeysByProjectKey: ReadonlyMap<string, readonly string[]>
  /** Every execution host that owns a repository ID. */
  hostIdsByRepoId: ReadonlyMap<string, ReadonlySet<ExecutionHostId>>
  /** The focused runtime host, which host-less repos and worktrees inherit. */
  defaultHostId: ExecutionHostId
  /** Both ids of a merged SSH host, keyed by either; absent ids stand only for themselves. */
  equivalentHostIdsById?: ReadonlyMap<string, readonly ExecutionHostId[]>
}

/** Single-choice axes are hidden, so the Filter menu only exists with two or more of either. */
export function hasPaletteFilterChoices(model: PaletteFilterModel): boolean {
  return model.hosts.length > 1 || model.repositories.length > 1
}

function buildRepoHostIndex(repos: readonly Repo[]): Map<string, Set<ExecutionHostId>> {
  const hostIdsByRepoId = new Map<string, Set<ExecutionHostId>>()
  for (const repo of repos) {
    const hostIds = hostIdsByRepoId.get(repo.id) ?? new Set<ExecutionHostId>()
    hostIds.add(getRepoExecutionHostId(repo))
    hostIdsByRepoId.set(repo.id, hostIds)
  }
  return hostIdsByRepoId
}

export type PaletteFilterWorktree = Pick<
  Worktree,
  'repoId' | 'id' | 'hostId' | 'runtimeOwnerEnvironmentId'
>

export function resolveWorktreeFilterHostId(
  worktree: PaletteFilterWorktree,
  { hostIdsByRepoId, defaultHostId }: Pick<PaletteFilterModel, 'hostIdsByRepoId' | 'defaultHostId'>
): ExecutionHostId {
  const owners = hostIdsByRepoId.get(worktree.repoId)
  return (
    getPaletteWorktreeExecutionHostId(worktree) ??
    (owners?.size === 1 ? owners.values().next().value : undefined) ??
    defaultHostId
  )
}

export function resolveWorktreeFilterRepoKey(
  { repoId }: Pick<Worktree, 'repoId'>,
  hostId: ExecutionHostId,
  hostIdsByRepoId: PaletteFilterModel['hostIdsByRepoId']
): string {
  const owners = hostIdsByRepoId.get(repoId)
  // A workspace can run on a different host from its sole repository registration.
  const repoHost = owners?.size === 1 ? (owners.values().next().value ?? hostId) : hostId
  return getRepoHostIdentityForParts(repoId, repoHost)
}

function buildProjectRepoKeysByRepoId(
  projectHostSetups: readonly ProjectHostSetup[]
): Map<string, readonly string[]> {
  const projectRepoKeysByRepoId = new Map<string, readonly string[]>()
  for (const setups of indexProjectHostSetupsByProjectId(projectHostSetups).values()) {
    // Planned setups carry no repo yet, and Settings pages list only setups with one.
    const repoKeys = setups.flatMap((setup) =>
      setup.repoId.trim() ? [getRepoHostIdentityForParts(setup.repoId, setup.hostId)] : []
    )
    for (const setup of setups) {
      if (setup.repoId.trim()) {
        projectRepoKeysByRepoId.set(setup.repoId, repoKeys)
      }
    }
  }
  return projectRepoKeysByRepoId
}

/** What the per-project Settings filter reads; built apart so worktree activity leaves it untouched. */
export type PaletteSettingsFilterIndex = Pick<
  PaletteFilterModel,
  'hostIdsByRepoId' | 'defaultHostId'
> & {
  /** Repository IDs of every host setup in each repo's project, as one per-project Settings page covers. */
  projectRepoKeysByRepoId: ReadonlyMap<string, readonly string[]>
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
    hostIdsByRepoId: buildRepoHostIndex(repos),
    projectRepoKeysByRepoId: buildProjectRepoKeysByRepoId(projectHostSetups),
    defaultHostId
  }
}

export function buildPaletteFilterModel({
  repos,
  worktrees,
  hostOptions,
  projects,
  projectHostSetups,
  groupingSettings,
  defaultHostId = LOCAL_EXECUTION_HOST_ID
}: {
  repos: readonly Repo[]
  worktrees: readonly Worktree[]
  hostOptions: readonly SidebarHostOption[]
  projects: readonly Project[]
  projectHostSetups: readonly ProjectHostSetup[]
  groupingSettings?: ProjectGroupingSettings
  defaultHostId?: ExecutionHostId
}): PaletteFilterModel {
  const hostIdsByRepoId = buildRepoHostIndex(repos)
  const targets = buildPaletteProjectTargets(repos, {
    projects,
    projectHostSetups,
    groupingSettings
  })
  const repoKeysByProjectKey = new Map<string, string[]>()
  for (const { key, identity } of targets) {
    const keys = repoKeysByProjectKey.get(key)
    if (keys) {
      keys.push(identity)
    } else {
      repoKeysByProjectKey.set(key, [identity])
    }
  }

  const worktreeCountByHostId = new Map<string, number>()
  const worktreeCountByRepoKey = new Map<string, number>()
  for (const worktree of worktrees) {
    if (worktree.isArchived || isWorktreeRetiredByRemoval(worktree)) {
      continue
    }
    const hostId = resolveWorktreeFilterHostId(worktree, { hostIdsByRepoId, defaultHostId })
    const repoKey = resolveWorktreeFilterRepoKey(worktree, hostId, hostIdsByRepoId)
    worktreeCountByHostId.set(hostId, (worktreeCountByHostId.get(hostId) ?? 0) + 1)
    worktreeCountByRepoKey.set(repoKey, (worktreeCountByRepoKey.get(repoKey) ?? 0) + 1)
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

  const repositoryLabels = getRepoDisplayLabelsByPath(targets.map(({ repo }) => repo))
  const listedRepoKeys = new Set(withoutHiddenRepos(repos).map(getRepoHostIdentity))
  const hostLabels = new Map(hosts.map((host) => [host.id, host.label]))
  const labelsByRepoId = new Map<string, Set<string>>()
  const duplicateLabels = new Map<string, Set<string>>()
  for (const { repo, twin } of targets) {
    if (!twin) {
      continue
    }
    const seen = labelsByRepoId.get(repo.id) ?? new Set<string>()
    if (seen.has(repo.displayName)) {
      const duplicates = duplicateLabels.get(repo.id) ?? new Set<string>()
      duplicates.add(repo.displayName)
      duplicateLabels.set(repo.id, duplicates)
    }
    seen.add(repo.displayName)
    labelsByRepoId.set(repo.id, seen)
  }
  const repositories = targets
    .filter(({ identity }) => listedRepoKeys.has(identity))
    .map(({ repo, identity, twin }) => {
      const hostId = getRepoExecutionHostId(repo)
      const hostLabel = hostLabels.get(hostId) ?? hostId
      const label = repositoryLabels.get(getRepoDisplayLabelKey(repo)) ?? repo.displayName
      return toFilterOption({
        id: identity,
        label: duplicateLabels.get(repo.id)?.has(repo.displayName)
          ? `${label} · ${hostLabel}`
          : label,
        detail: twin ? `${repo.path} · ${hostLabel}` : repo.path,
        count: worktreeCountByRepoKey.get(identity) ?? 0
      })
    })
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label) || a.id.localeCompare(b.id))

  return {
    hosts,
    repositories,
    repoKeysByProjectKey,
    hostIdsByRepoId,
    defaultHostId,
    equivalentHostIdsById
  }
}
