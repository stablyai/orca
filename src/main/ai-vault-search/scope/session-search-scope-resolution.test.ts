import { describe, expect, it } from 'vitest'

import { composeWorktreeId } from '../../../shared/worktree/id'
import type { SessionSearchScopeCatalog } from './session-search-scope-catalog'
import { resolveSessionSearchScope } from './session-search-scope-resolution'
import { sessionSearchScopeCatalogFromStore } from './session-search-store-scope-catalog'
import { resolveWorkspaceSearchOwner } from './workspace-search-owner-resolution'

const worktreeId = composeWorktreeId('repo-1', '/work/task/repo')

const catalog: SessionSearchScopeCatalog = {
  repos: [{ id: 'repo-1', path: '/repos/app', kind: 'git' }],
  executionHostId: 'local',
  readFolderHostState: () => ({ folderWorkspaces: [], projectGroups: [], repos: [] }),
  projects: [],
  projectHostSetups: [],
  worktreeMeta: { [worktreeId]: { taskFolderRoot: '/work/task' } },
  settings: { workspaceDir: '/workspaces', nestWorkspaces: true }
}

describe('resolveSessionSearchScope task folder root', () => {
  it('keeps task folder root sessions in a Workspace-scope query', () => {
    expect(resolveSessionSearchScope({ kind: 'workspace', worktreeId }, catalog)).toEqual({
      kind: 'resolved',
      paths: ['/work/task']
    })
  })

  it('scopes a plain-folder task workspace to its task folder root', () => {
    const folderWorktreeId = composeWorktreeId('folder-1', '/projects/mono')
    const folderCatalog: SessionSearchScopeCatalog = {
      ...catalog,
      repos: [{ id: 'folder-1', path: '/projects/mono', kind: 'folder' }],
      worktreeMeta: { [folderWorktreeId]: { taskFolderRoot: '/workspaces/mono/task-a' } }
    }
    expect(
      resolveSessionSearchScope({ kind: 'workspace', worktreeId: folderWorktreeId }, folderCatalog)
    ).toEqual({ kind: 'resolved', paths: ['/workspaces/mono/task-a'] })
  })

  it('keeps task folder root sessions in a Project-scope query', () => {
    const scope = resolveSessionSearchScope({ kind: 'project', projectKey: 'repo:repo-1' }, catalog)
    expect(scope.kind === 'resolved' ? scope.paths : []).toContain('/work/task')
  })
})

describe('resolveSessionSearchScope folder workspaces', () => {
  const hostCatalog = sessionSearchScopeCatalogFromStore(
    {
      getRepos: () => [],
      getFolderWorkspaces: () => [
        { id: 'here', projectGroupId: 'group-1', folderPath: '/work/mono' },
        { id: 'away', projectGroupId: 'group-1', folderPath: '/srv/mono', connectionId: 'box' }
      ],
      getProjectGroups: () => [{ id: 'group-1' }],
      getProjects: () => [],
      getProjectHostSetups: () => [],
      getAllWorktreeMeta: () => ({}),
      getSettings: () => ({ workspaceDir: '/workspaces', nestWorkspaces: true })
    },
    'local'
  )

  it('scopes a Workspace query to the folder', () => {
    expect(
      resolveSessionSearchScope({ kind: 'workspace', worktreeId: 'folder:here' }, hostCatalog)
    ).toEqual({ kind: 'resolved', paths: ['/work/mono'] })
  })

  it('scopes a Project query to its group folders on the answering host only', () => {
    const projectKey = 'repo:folder-workspace:group-1'
    expect(resolveSessionSearchScope({ kind: 'project', projectKey }, hostCatalog)).toEqual({
      kind: 'resolved',
      paths: ['/work/mono']
    })
  })

  it('marks sharesPath when multiple workspaces share one folder path', () => {
    const folderB = 'folder-p::/path/to/P::workspace:11111111-2222-4333-8444-555555555555'
    const sharedFolderCatalog: SessionSearchScopeCatalog = {
      ...catalog,
      repos: [{ id: 'folder-p', path: '/path/to/P', kind: 'folder' }],
      readFolderHostState: () => ({
        folderWorkspaces: [
          { id: 'fw-1', projectGroupId: 'g-shared', folderPath: '/work/shared' },
          { id: 'fw-2', projectGroupId: 'g-shared', folderPath: '/work/shared' },
          { id: 'fw-unique', projectGroupId: 'g-shared', folderPath: '/work/unique' }
        ],
        projectGroups: [{ id: 'g-shared' }],
        repos: []
      }),
      worktreeMeta: { [folderB]: {} }
    }
    expect(
      resolveWorkspaceSearchOwner({ kind: 'workspace', worktreeId: folderB }, sharedFolderCatalog)
    ).toEqual({ worktreeId: folderB, sharesPath: true })
    expect(
      resolveWorkspaceSearchOwner(
        { kind: 'workspace', worktreeId: 'folder:fw-1' },
        sharedFolderCatalog
      )
    ).toEqual({ worktreeId: 'folder:fw-1', sharesPath: true })
    expect(
      resolveWorkspaceSearchOwner(
        { kind: 'workspace', worktreeId: 'folder:fw-unique' },
        sharedFolderCatalog
      )
    ).toEqual({ worktreeId: 'folder:fw-unique' })
  })
})
