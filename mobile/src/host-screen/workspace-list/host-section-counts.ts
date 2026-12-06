import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../src/shared/execution-host/execution-host'
import { getRepoHostIdentityForParts } from '../../../../src/shared/repository/repo-host-identity'
import { projectGroupIdFromRepoId } from '../../../../src/shared/folder-workspaces/folder-workspace-worktree'
import { getProjectGroupHeaderKey } from '../../../../src/shared/sidebar-list/sections/group-keys'
import type {
  FilterState,
  Section,
  Worktree
} from '../../worktree/workspace-list/workspace-list-types'
import { getWorktreeRowIdentity } from '../../worktree/row-presentation/worktree-host-row-identity'
import type { HostWorktreeDisplay } from '../catalog/host-worktree-display'
import { selectCatalogMembership, type hostCatalogDependencies } from './host-catalog-dependencies'

function catalogRowKey(row: Worktree): string {
  return getRepoHostIdentityForParts(row.repoId, row.hostId ?? LOCAL_EXECUTION_HOST_ID)
}

export function hostSectionCounts(args: {
  sections: readonly Section[]
  display: HostWorktreeDisplay
  feed: boolean
  filters?: Pick<FilterState, 'filterRepoIds' | 'visibleHostIds'>
  dependencies: ReturnType<typeof hostCatalogDependencies>
}): Map<string, number | null> {
  const { sections, display, feed, dependencies } = args
  const listing = display.listing
  const { coverage, membership, registrations } = dependencies
  if (
    feed ||
    !listing ||
    display.source === 'transient' ||
    display.source === 'restored' ||
    listing.truncated ||
    coverage?.overflow ||
    (listing.mode === 'paged' && display.failure)
  ) {
    return new Map(sections.map((section) => [section.key, null]))
  }
  if (listing.mode === 'legacy') {
    return new Map(
      sections.map((section) => [
        section.key,
        display.source === 'legacy' ? (section.count ?? section.data.length) : null
      ])
    )
  }

  const { repoKeys, complete, selected } = selectCatalogMembership(dependencies, args.filters)
  const unknown = coverage?.unknown.filter(([key]) => selected(key)) ?? []
  const unknownHost = unknown.some(([key]) => key.startsWith('host:'))
  const unknownRepos = new Set(unknown.map(([key]) => key.slice(key.indexOf('\0') + 1)))
  const admittedRows = new Map(
    display.rows.map((row) => [getWorktreeRowIdentity(row), catalogRowKey(row)])
  )
  const rowProven = (row: Worktree) => {
    const key = catalogRowKey(row)
    return admittedRows.get(getWorktreeRowIdentity(row)) === key && membership.has(key)
  }
  const counts = new Map<string, number | null>()
  const directProjects = new Map<string, { count: number; proven: boolean }>()
  for (const section of sections) {
    if (section.isProjectGroup) {
      continue
    }
    const rows = section.countRows ?? section.data.map(({ row }) => row)
    const count = section.count ?? section.data.length
    const sectionKey = section.collapseKey ?? section.key
    const repo = section.repo
    const contributors = section.countRepoIds
    const project = contributors !== undefined || repo !== undefined
    const directRepoId = repo?.id ?? contributors?.[0]
    const keys = directRepoId ? repoKeys.get(directRepoId) : undefined
    const repoKey = repo && getRepoHostIdentityForParts(repo.id, getRepoExecutionHostId(repo))
    const projectProven =
      directRepoId !== undefined &&
      !unknownHost &&
      !unknownRepos.has(directRepoId) &&
      sectionKey === `repo:${directRepoId}` &&
      (!contributors || (contributors.length === 1 && contributors[0] === directRepoId)) &&
      (keys
        ? keys.every((key) => membership.has(key)) &&
          (rows.length > 0 || (!!repoKey && keys.includes(repoKey))) &&
          rows.every((row) => row.repoId === directRepoId)
        : rows.length > 0 &&
          rows.every(
            (row) => row.repoId === directRepoId && row.workspaceKind === 'folder-workspace'
          ))
    const proven =
      rows.length === count && rows.every(rowProven) && (project ? projectProven : complete)
    counts.set(section.key, proven ? count : null)

    const ancestors = section.projectGroupAncestors ?? []
    const groupKey = ancestors.at(-1)
    if (groupKey) {
      const group = directProjects.get(groupKey) ?? { count: 0, proven: true }
      group.count += 1
      group.proven &&=
        proven &&
        !!keys?.every(
          (key) => getProjectGroupHeaderKey(registrations.get(key)?.[2] ?? null) === groupKey
        )
      directProjects.set(groupKey, group)
    }
  }

  // Group parentage comes from separate decoration. Prove only the direct contents of a group.
  const nestedGroups = new Set(
    sections
      .filter((section) => section.isProjectGroup)
      .flatMap((section) => section.projectGroupAncestors ?? [])
  )
  const uncertainGroups = new Set<string>()
  const unplacedUnknown = unknown.some(([key]) => {
    if (registrations.has(key)) {
      return false
    }
    const group = projectGroupIdFromRepoId(key.slice(key.indexOf('\0') + 1))
    if (group) {
      uncertainGroups.add(getProjectGroupHeaderKey(group))
    }
    return !group
  })
  for (const [key, , group] of registrations.values()) {
    if (group && selected(key) && !membership.has(key)) {
      uncertainGroups.add(getProjectGroupHeaderKey(group))
    }
  }
  for (const section of sections) {
    if (!section.isProjectGroup) {
      continue
    }
    const key = section.collapseKey ?? section.key
    const direct = directProjects.get(key)
    const folders = section.data.filter(({ row }) => row.workspaceKind === 'folder-workspace')
    const count = section.count ?? section.data.length
    const proven =
      !!coverage &&
      !unplacedUnknown &&
      count > 0 &&
      !nestedGroups.has(key) &&
      !uncertainGroups.has(key) &&
      direct?.proven !== false &&
      count === (direct?.count ?? 0) + folders.length &&
      section.data.every(({ row }) => rowProven(row)) &&
      folders.every(
        ({ row }) => getProjectGroupHeaderKey(projectGroupIdFromRepoId(row.repoId)) === key
      )
    counts.set(section.key, proven ? count : null)
  }
  return new Map(sections.map(({ key }) => [key, counts.get(key) ?? null]))
}
