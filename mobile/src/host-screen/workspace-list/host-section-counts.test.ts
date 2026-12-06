import { describe, expect, it } from 'vitest'
import { folderWorkspaceRepoId } from '../../../../src/shared/folder-workspaces/folder-workspace-worktree'
import type { ProjectGroup } from '../../../../src/shared/project/groups/project-group-types'
import { getRepoHostIdentity } from '../../../../src/shared/repository/repo-host-identity'
import { getProjectGroupHeaderKey } from '../../../../src/shared/sidebar-list/sections/group-keys'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../../src/shared/workspace-view/workspace-row-filters'
import type { WorktreeCatalogCoverage } from '../../../../src/shared/worktree/catalog/worktree-catalog-coverage'
import {
  buildSections,
  NO_PROJECT_SECTION_CATALOG
} from '../../worktree/workspace-list/workspace-list-sections'
import type { HostWorktreeDisplay } from '../catalog/host-worktree-display'
import type { SectionRepo, Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { hostCatalogCanProveEmpty, hostCatalogDependencies } from './host-catalog-dependencies'
import { hostSectionCounts } from './host-section-counts'

const group: ProjectGroup = {
  id: 'studio',
  name: 'Studio',
  parentPath: null,
  parentGroupId: null,
  createdFrom: 'manual',
  tabOrder: 0,
  isCollapsed: true,
  color: null,
  createdAt: 1,
  updatedAt: 1
}
const git: SectionRepo = {
  id: 'git',
  displayName: 'Git project',
  path: '/seeded/git',
  projectGroupId: group.id
}
const folder: SectionRepo = {
  id: folderWorkspaceRepoId(group.id),
  displayName: 'Folder workspace',
  path: '/seeded/folder'
}
const ssh: SectionRepo = {
  ...git,
  displayName: 'SSH twin',
  path: '/remote/git',
  connectionId: 'seeded-ssh'
}
const gitKey = getRepoHostIdentity(git)
const folderKey = getRepoHostIdentity(folder)
const sshKey = getRepoHostIdentity(ssh)
const groupKey = getProjectGroupHeaderKey(group.id)

function workspace(repo: SectionRepo): Worktree {
  return {
    worktreeId: `${repo.id}::${repo.path}`,
    repoId: repo.id,
    repo: repo.displayName,
    hostId: repo.connectionId ? 'ssh:seeded-ssh' : 'local',
    branch: '',
    displayName: repo.displayName,
    path: repo.path,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null
  }
}
const gitRow = workspace(git)
const folderRow = { ...workspace(folder), workspaceKind: 'folder-workspace' as const }
const registrations: WorktreeCatalogCoverage['registrations'] = [git, ssh].map((repo) => [
  getRepoHostIdentity(repo),
  repo.path,
  repo.projectGroupId ?? null,
  repo.displayName
])

function listing(
  rows = [gitRow, folderRow],
  coverage: Partial<WorktreeCatalogCoverage> = {}
): HostWorktreeDisplay {
  return {
    source: 'live',
    rows,
    listing: {
      mode: 'paged',
      enumerated: rows.length,
      totalCount: rows.length,
      truncated: false,
      coverage: {
        current: rows.includes(folderRow) ? [gitKey, folderKey] : [gitKey],
        lastStored: [sshKey],
        unknown: [],
        registrations,
        overflow: false,
        ...coverage
      }
    }
  }
}

function sections(
  display: HostWorktreeDisplay,
  repos: readonly SectionRepo[] = [],
  localOnly = false
) {
  const filters = {
    ...NO_WORKSPACE_ROW_FILTERS,
    visibleHostIds: localOnly ? ['local' as const] : null
  }
  return {
    sections: buildSections(
      (_key, fallback) => fallback,
      display.rows,
      'name',
      filters,
      '',
      'repo',
      new Set([gitRow.worktreeId]),
      { ...NO_PROJECT_SECTION_CATALOG, repos, projectGroups: [group] },
      undefined,
      undefined,
      true
    ),
    filters
  }
}

function counts(
  display: HostWorktreeDisplay,
  repos: readonly SectionRepo[] | undefined,
  localOnly = false,
  held?: ReturnType<typeof hostCatalogDependencies>['contradictions']
) {
  return hostSectionCounts({
    ...sections(display, repos, localOnly),
    display,
    dependencies: hostCatalogDependencies(display, repos, held),
    feed: false
  })
}

describe('hosted section count proof', () => {
  it('keeps real row and registered-zero proof through missing metadata and an authoritative match', () => {
    const display = listing()
    for (const metadata of [undefined, [git, ssh], undefined]) {
      const countsBySection = counts(display, metadata)
      expect(countsBySection.get('repo:git')).toBe(1)
      expect(countsBySection.get('pinned')).toBe(1)
      const zero = listing([])
      const dependencies = hostCatalogDependencies(zero, metadata)
      expect(dependencies.mismatched.size).toBe(0)
      expect(hostCatalogCanProveEmpty(zero, dependencies, NO_WORKSPACE_ROW_FILTERS, false)).toBe(
        true
      )
    }
    expect([...hostCatalogDependencies(display, []).mismatched.values()]).toEqual([
      'Git project',
      'SSH twin'
    ])
  })

  it('distinguishes a known view-hidden registration and scopes partial and filtered proof to selected hosts and repos', () => {
    const display = listing([gitRow, folderRow], { lastStored: [], unknown: [[sshKey, 'failed']] })
    expect(hostCatalogDependencies(display, [{ ...git, hiddenAt: 2 }, ssh]).mismatched.size).toBe(0)
    expect(counts(display, [git, ssh]).get('repo:git')).toBeNull()
    expect(counts(display, [git, ssh]).get('pinned')).toBeNull()
    const local = counts(display, [git, ssh], true)
    expect(local.get('repo:git')).toBe(1)
    expect(local.get(groupKey)).toBe(2)
    expect(local.get('pinned')).toBe(1)

    const dependencies = hostCatalogDependencies(display, undefined)
    const filteredProof = (repo: string) =>
      hostCatalogCanProveEmpty(
        display,
        dependencies,
        {
          visibleHostIds: ['local'],
          filterRepoIds: [repo]
        },
        true
      )
    expect(filteredProof('git')).toBe(true)
    expect(filteredProof('missing')).toBe(false)
    expect(hostCatalogCanProveEmpty(display, dependencies, NO_WORKSPACE_ROW_FILTERS, false)).toBe(
      false
    )
  })

  it('keeps an admitted move or deletion scoped through missing metadata until compatible evidence', () => {
    const display = listing()
    const moved = { ...git, path: '/seeded/moved', projectGroupId: null }
    const change = hostCatalogDependencies(display, [moved])
    expect([...change.mismatched]).toEqual([
      [gitKey, 'Git project'],
      [sshKey, 'SSH twin']
    ])
    const pending = counts(display, undefined, false, change.contradictions)
    expect(pending.get('repo:git')).toBeNull()
    expect(pending.get(groupKey)).toBeNull()
    expect(pending.get('pinned')).toBeNull()
    expect(counts(display, [git, ssh], false, change.contradictions).get('pinned')).toBe(1)

    const settledCatalog = listing([gitRow, folderRow], {
      lastStored: [],
      registrations: [[gitKey, moved.path, null, git.displayName]]
    })
    const settled = hostCatalogDependencies(settledCatalog, undefined, change.contradictions)
    expect(settled.mismatched.size).toBe(0)
  })
})
