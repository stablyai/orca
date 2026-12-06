import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../src/shared/execution-host/execution-host'
import { getRepoHostIdentityForParts } from '../../../../src/shared/repository/repo-host-identity'
import { projectGroupIdFromRepoId } from '../../../../src/shared/folder-workspaces/folder-workspace-worktree'
import { getProjectGroupHeaderKey } from '../../../../src/shared/sidebar-list/sections/group-keys'
import type { ProjectGroup } from '../../../../src/shared/project/groups/project-group-types'
import type {
  FilterState,
  Section,
  SectionRepo
} from '../../worktree/workspace-list/workspace-list-types'
import { legacyListingOmissions } from '../../worktree/catalog/hosted-worktree-catalog-listing'
import type { HostWorktreeDisplay } from '../catalog/host-worktree-display'
import type { hostCatalogDependencies } from './host-catalog-dependencies'

export function hostSectionCounts(args: {
  sections: readonly Section[]
  display: HostWorktreeDisplay
  repos: readonly SectionRepo[]
  groups: readonly ProjectGroup[]
  feed: boolean
  filters?: Pick<FilterState, 'filterRepoIds' | 'visibleHostIds'>
  dependencies: ReturnType<typeof hostCatalogDependencies>
}): Map<string, number | null> {
  const { sections, display, feed } = args
  const listing = display.listing
  const { coverage, membership, mismatched, registrations } = args.dependencies
  const visibleHosts = args.filters?.visibleHostIds && new Set<string>(args.filters.visibleHostIds)
  const selectedRepos = args.filters?.filterRepoIds.length
    ? new Set(args.filters.filterRepoIds)
    : null
  const selected = (key: string): boolean => {
    const split = key.indexOf('\0')
    if (split === -1) {
      return !visibleHosts || visibleHosts.has(key.replace(/^host:/, ''))
    }
    return (
      (!visibleHosts || visibleHosts.has(key.slice(0, split))) &&
      (!selectedRepos || selectedRepos.has(key.slice(split + 1)))
    )
  }
  const repos = args.repos.filter((repo) => !repo.hiddenAt)
  const repoKeys = new Map(
    repos.map((repo) => [repo, getRepoHostIdentityForParts(repo.id, getRepoExecutionHostId(repo))])
  )
  const keysById = new Map<string, string[]>()
  for (const [repo, key] of repoKeys) {
    if (!selected(key)) {
      continue
    }
    const keys = keysById.get(repo.id) ?? []
    keys.push(key)
    keysById.set(repo.id, keys)
  }
  const parentByGroup = new Map(args.groups.map((group) => [group.id, group.parentGroupId]))
  const groupDependencies = new Map<string, Set<string>>()
  function addGroupDependency(group: string | null, key: string): void {
    if (!selected(key)) {
      return
    }
    const seen = new Set<string>()
    while (group && !seen.has(group)) {
      seen.add(group)
      const header = getProjectGroupHeaderKey(group)
      const keys = groupDependencies.get(header) ?? new Set()
      keys.add(key)
      groupDependencies.set(header, keys)
      group = parentByGroup.get(group) ?? null
    }
  }
  for (const [repo, key] of repoKeys) {
    addGroupDependency(repo.projectGroupId ?? null, key)
  }
  for (const [key, , group] of registrations.values()) {
    addGroupDependency(group, key)
  }
  const rowKey = (row: HostWorktreeDisplay['rows'][number]) =>
    getRepoHostIdentityForParts(row.repoId, row.hostId ?? LOCAL_EXECUTION_HOST_ID)
  for (const row of display.rows) {
    const group = projectGroupIdFromRepoId(row.repoId)
    if (group) {
      addGroupDependency(group, rowKey(row))
    }
  }
  const allComplete =
    coverage &&
    !coverage.unknown.some(([key]) => selected(key)) &&
    ![...mismatched.keys()].some(selected)
  return new Map(
    sections.map((section) => {
      const number = section.count ?? section.data.length
      if (
        feed ||
        !listing ||
        display.source === 'transient' ||
        display.source === 'restored' ||
        listing.truncated ||
        coverage?.overflow
      ) {
        return [section.key, null]
      }
      if (listing.mode === 'legacy') {
        return [
          section.key,
          display.source === 'legacy' && legacyListingOmissions(listing).length === 0
            ? number
            : null
        ]
      }
      const knownRows = section.data.every(({ row }) => membership.has(rowKey(row)))
      const groupKeys = groupDependencies.get(section.collapseKey ?? section.key)
      const repoKey = section.repo
        ? getRepoHostIdentityForParts(section.repo.id, getRepoExecutionHostId(section.repo))
        : null
      const complete = section.isProjectGroup
        ? groupKeys && [...groupKeys].every((key) => membership.has(key))
        : section.countRepoIds?.length
          ? section.countRepoIds.every((id) => {
              const keys = keysById.get(id)
              return keys && keys.every((key) => membership.has(key))
            })
          : repoKey
            ? membership.has(repoKey)
            : allComplete
      return [section.key, complete && knownRows ? number : null]
    })
  )
}
