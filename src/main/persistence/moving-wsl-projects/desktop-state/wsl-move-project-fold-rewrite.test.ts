import { expect, it } from 'vitest'
import { addHostProjectGroups } from './wsl-move-project-fold-rewrite'

const scope = {
  inScope: (owner: string) => owner === 'folder:moved-folder',
  repoInScope: (repoId: string) => repoId === 'moved',
  worktreeId: (id: string) => id,
  path: (value: string) => value,
  destinationHostId: 'runtime:env'
} as const
const catalog = {
  projects: [
    { id: 'github:acme/app', sourceRepoIds: ['other', 'moved'] },
    { id: 'github:acme/docs', sourceRepoIds: ['other'] }
  ],
  repos: [
    { id: 'moved', projectGroupId: 'inner' },
    { id: 'other', projectGroupId: 'other-group' }
  ],
  folderWorkspaces: [{ id: 'moved-folder', projectGroupId: 'folder-group' }],
  projectGroups: [
    { id: 'outer', parentGroupId: null },
    { id: 'inner', parentGroupId: 'outer' },
    { id: 'folder-group', parentGroupId: null },
    { id: 'other-group', parentGroupId: null }
  ]
}

it('copies the fold of every header over a moved project, and only those', () => {
  const folded = [
    'repo:moved',
    'repo:other',
    'project:github:acme/app',
    'project:github:acme/app::setup:moved',
    'project:github:acme/app::setup:other',
    'project:github:acme/docs',
    'project-group:outer',
    'project-group:inner',
    'project-group:folder-group',
    'project-group:other-group'
  ]
  const next = addHostProjectGroups(folded, scope, catalog)
  expect(next).toEqual([
    ...folded,
    'repo:moved:host:runtime:env',
    'project:github:acme/app:host:runtime:env',
    'project:github:acme/app::setup:moved:host:runtime:env',
    'project-group:outer:host:runtime:env',
    'project-group:inner:host:runtime:env',
    'project-group:folder-group:host:runtime:env'
  ])
  expect(addHostProjectGroups(next ?? [], scope, catalog)).toBeNull()
})
