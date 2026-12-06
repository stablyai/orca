import { describe, expect, it } from 'vitest'
import { folderWorkspaceRepoId } from '../../../../src/shared/folder-workspaces/folder-workspace-worktree'
import type { ProjectGroup } from '../../../../src/shared/project/groups/project-group-types'
import { getRepoHostIdentity } from '../../../../src/shared/repository/repo-host-identity'
import { getProjectGroupHeaderKey } from '../../../../src/shared/sidebar-list/sections/group-keys'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../../src/shared/workspace-view/workspace-row-filters'
import type { WorktreeCatalogCoverage } from '../../../../src/shared/worktree/catalog/worktree-catalog-coverage'
import type { HostWorktreeDisplay } from '../catalog/host-worktree-display'
import type {
  Section,
  SectionRepo,
  Worktree
} from '../../worktree/workspace-list/workspace-list-types'
import { hostCatalogDependencies } from './host-catalog-dependencies'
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
const gitRow = { row: workspace(git), view: {} }
const folderRow = {
  row: { ...workspace(folder), workspaceKind: 'folder-workspace' as const },
  view: {}
}
const sections: Section[] = [
  { key: 'git', title: git.displayName, repo: git, data: [gitRow] },
  { key: 'folder', title: folder.displayName, repo: folder, data: [folderRow] },
  { key: groupKey, title: group.name, isProjectGroup: true, count: 2, data: [] },
  { key: 'pinned', title: 'Pinned', data: [gitRow] },
  { key: 'all', title: 'All', data: [gitRow, folderRow] }
]
const registrations: WorktreeCatalogCoverage['registrations'] = [git, folder, ssh].map((repo) => [
  getRepoHostIdentity(repo),
  repo.path,
  repo.projectGroupId ?? null,
  repo.displayName
])

function listing(coverage: Partial<WorktreeCatalogCoverage> = {}): HostWorktreeDisplay {
  return {
    source: 'live',
    rows: [gitRow.row, folderRow.row],
    listing: {
      mode: 'paged',
      enumerated: 2,
      totalCount: 2,
      truncated: false,
      coverage: {
        current: [gitKey, folderKey],
        lastStored: [sshKey],
        unknown: [],
        registrations,
        overflow: false,
        ...coverage
      }
    }
  }
}

function counts(
  display: HostWorktreeDisplay,
  repos: readonly SectionRepo[] | undefined,
  localOnly = false
) {
  return hostSectionCounts({
    sections,
    display,
    repos: repos ?? [],
    groups: [group],
    dependencies: hostCatalogDependencies(display, repos),
    feed: false,
    filters: { ...NO_WORKSPACE_ROW_FILTERS, visibleHostIds: localOnly ? ['local'] : null }
  })
}

describe('hosted section count proof', () => {
  it('keeps an unread repo catalog distinct from an answered empty one', () => {
    const display = listing()
    expect(hostCatalogDependencies(display, undefined).mismatched.size).toBe(0)
    expect([...hostCatalogDependencies(display, []).mismatched.values()]).toEqual([
      'Git project',
      'Folder workspace',
      'SSH twin'
    ])
    expect([...counts(display, undefined).values()]).toEqual([null, null, null, null, null])
    expect([...counts(display, []).values()]).toEqual([null, null, null, null, null])
  })

  it('keeps a view-hidden registration known while distinguishing its SSH twin', () => {
    const display = listing()
    const repos = [{ ...git, hiddenAt: 2 }, folder, ssh]
    expect(hostCatalogDependencies(display, repos).mismatched.size).toBe(0)
    expect([...hostCatalogDependencies(display, [repos[0]!, folder]).mismatched.keys()]).toEqual([
      sshKey
    ])
  })

  it('masks only affected repo counts and respects the host filter, including in a collapsed group', () => {
    const display = listing({ lastStored: [], unknown: [[sshKey, 'failed']] })
    expect([...counts(display, [git, folder, ssh]).values()]).toEqual([1, 1, null, null, null])
    expect([...counts(display, [git, folder, ssh], true).values()]).toEqual([1, 1, 2, 1, 2])
  })

  it('invalidates moved and deleted contributors without invalidating a folder in the same group', () => {
    const display = listing()
    const repos = [{ ...git, path: '/seeded/moved', projectGroupId: null }, folder]
    const dependencies = hostCatalogDependencies(display, repos)
    expect([...dependencies.mismatched]).toEqual([
      [gitKey, 'Git project'],
      [sshKey, 'SSH twin']
    ])
    expect([...counts(display, repos).values()]).toEqual([null, 1, null, null, null])
  })
})
