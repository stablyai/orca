import { describe, expect, it } from 'vitest'

import { composeWorktreeId } from '../../../shared/worktree/id'
import type { SessionSearchScopeCatalog } from './session-search-scope-catalog'
import { resolveSessionSearchScope } from './session-search-scope-resolution'

const worktreeId = composeWorktreeId('repo-1', '/work/task/repo')

const catalog: SessionSearchScopeCatalog = {
  repos: [{ id: 'repo-1', path: '/repos/app', kind: 'git' }],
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
