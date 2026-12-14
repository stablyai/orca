import { expect, it } from 'vitest'

import type { SessionSearchScopeCatalog } from './session-search-scope-catalog'
import { resolveSessionSearchScope } from './session-search-scope-resolution'

type FolderRow = ReturnType<
  SessionSearchScopeCatalog['readFolderHostState']
>['folderWorkspaces'][number]

const MEMBERS = 200
const OTHERS = 300

// #67619: a Project query in a folder group reads the folder catalog a fixed number of times, not once per member.
it('resolves a folder group Project scope without rescanning the folder catalog per member', () => {
  let idReads = 0
  const row = (id: string, projectGroupId: string, folderPath: string): FolderRow =>
    Object.defineProperty({ projectGroupId, folderPath } as FolderRow, 'id', {
      enumerable: true,
      get: () => {
        idReads += 1
        return id
      }
    })
  const folderWorkspaces = [
    ...Array.from({ length: MEMBERS }, (_, i) => row(`member-${i}`, 'group-1', `/work/f-${i}`)),
    row('nested', 'group-1', '/work/f-1/packages/app'),
    row('sibling', 'group-1', '/work/f-1-b'),
    ...Array.from({ length: OTHERS }, (_, i) => row(`other-${i}`, 'group-2', `/else/f-${i}`))
  ]
  const catalog: SessionSearchScopeCatalog = {
    repos: [],
    executionHostId: 'local',
    readFolderHostState: () => ({
      folderWorkspaces,
      projectGroups: [{ id: 'group-1' }, { id: 'group-2' }],
      repos: []
    }),
    projects: [],
    projectHostSetups: [],
    worktreeMeta: {},
    settings: { workspaceDir: '/workspaces', nestWorkspaces: true }
  }

  const scope = resolveSessionSearchScope(
    { kind: 'project', projectKey: 'repo:folder-workspace:group-1' },
    catalog
  )

  expect(scope).toEqual({
    kind: 'resolved',
    paths: [...Array.from({ length: MEMBERS }, (_, i) => `/work/f-${i}`), '/work/f-1-b']
  })
  expect(idReads).toBe(1310)
})
