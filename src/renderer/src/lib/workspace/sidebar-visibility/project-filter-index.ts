import {
  projectsHiddenHostsRevision,
  userManagedRepos,
  withoutHiddenRepos
} from '#shared/project/catalog/hidden-projects'
import type { Repo } from '#shared/repository/repo-types'
import {
  getRepoDisplayLabelKey,
  getRepoDisplayLabelsByPath
} from '#shared/repository/appearance/repo-display-labels'
import type { ProjectSectionModel } from '#shared/sidebar-list/sections/project-section-grouping'
import {
  groupProjectFilterRepos,
  changeProjectSelection,
  projectSelectionCount
} from '#shared/sidebar-list/sections/project-filter-selection'
import { searchRepos } from '@/lib/workspace/catalog/repo-search'

export type ProjectFilterRow = Repo & {
  label: string
  checkouts: Repo[]
  sshOnly: boolean
  checked: boolean
  repoIds: string[]
}

// Filtering allocates when a checkout is hidden. Keep those arrays stable across menu and badge
// readers, but never reuse them after another window policy changes which hosts are listed.
const eligibleCatalogs = new WeakMap<
  readonly Repo[],
  {
    revision: number
    listed?: readonly Repo[]
    managed?: readonly Repo[]
  }
>()

export function projectFilterRepos(repos: readonly Repo[], includeHidden = false) {
  const revision = projectsHiddenHostsRevision()
  let cached = eligibleCatalogs.get(repos)
  if (cached?.revision !== revision) {
    cached = { revision }
    eligibleCatalogs.set(repos, cached)
  }
  if (includeHidden) {
    cached.managed ??= userManagedRepos(repos)
    return cached.managed
  }
  cached.listed ??= withoutHiddenRepos(repos)
  return cached.listed
}

// Pickers and badges can mount independently. Reuse only the same eligible catalog and viewer choices.
const byCatalog = new WeakMap<
  readonly Repo[],
  { model: ProjectSectionModel; index: ReturnType<typeof createProjectFilterIndex> }
>()

export function buildProjectFilterIndex(repos: readonly Repo[], model: ProjectSectionModel) {
  const cached = byCatalog.get(repos)
  if (
    cached &&
    cached.model.projects === model.projects &&
    cached.model.projectHostSetups === model.projectHostSetups &&
    cached.model.groupingSettings === model.groupingSettings
  ) {
    return cached.index
  }
  const index = createProjectFilterIndex(repos, model)
  byCatalog.set(repos, { model, index })
  return index
}

function createProjectFilterIndex(repos: readonly Repo[], model: ProjectSectionModel) {
  const { byId, groups } = groupProjectFilterRepos(repos, model)
  const repoIdsByProjectKey = new Map<string, string[]>()
  const members = new Map<string, string[]>()
  const rows: ProjectFilterRow[] = []
  for (const [key, { repo, checkouts, repoIds }] of groups) {
    repoIdsByProjectKey.set(key, repoIds)
    for (const id of repoIds) {
      members.set(id, repoIds)
    }
    rows.push({
      ...repo,
      label: repo.displayName,
      checkouts,
      repoIds,
      checked: false,
      sshOnly: checkouts.every((checkout) => Boolean(checkout.connectionId))
    })
  }
  const labels = getRepoDisplayLabelsByPath(rows)
  for (const row of rows) {
    row.label = labels.get(getRepoDisplayLabelKey(row)) ?? row.displayName
  }
  function expand(ids: readonly string[]): string[] {
    const result = new Set<string>()
    for (const id of ids) {
      if (!result.has(id)) {
        for (const member of members.get(id) ?? [id]) {
          result.add(member)
        }
      }
    }
    return [...result]
  }
  function representatives(ids: readonly string[]): string[] {
    return [...new Set(ids.map((id) => members.get(id)?.[0] ?? id))]
  }
  function selection(ids: readonly string[]) {
    const selected = new Set(ids)
    const selectedRows: ProjectFilterRow[] = []
    const availableRows: ProjectFilterRow[] = []
    const options = rows.map((row) => {
      const group = row.repoIds
      const count = projectSelectionCount(group, selected)
      const option =
        count === 0
          ? row
          : count === group.length
            ? { ...row, checked: true }
            : { ...row, label: `${row.label} (${count}/${group.length})` }
      if (count) {
        selectedRows.push(option)
      }
      if (count < group.length) {
        availableRows.push(option)
      }
      return option
    })
    function change(id: string, add: boolean) {
      return changeProjectSelection(ids, members.get(id) ?? [id], add)
    }
    return { options, selectedRows, availableRows, change }
  }
  return { rows, byId, repoIdsByProjectKey, expand, representatives, selection }
}

export function searchProjectRows(rows: readonly ProjectFilterRow[], query: string) {
  if (!query.trim()) {
    return rows
  }
  const owner = new Map<Repo, ProjectFilterRow>()
  for (const row of rows) {
    owner.set(row, row)
    if (row.label !== row.displayName) {
      owner.set({ ...row, displayName: row.label }, row)
    }
    for (const checkout of row.checkouts) {
      owner.set(checkout, row)
    }
  }
  const result = new Set<ProjectFilterRow>()
  for (const hit of searchRepos([...owner.keys()], query)) {
    const row = owner.get(hit)
    if (row) {
      result.add(row)
    }
  }
  return [...result]
}
