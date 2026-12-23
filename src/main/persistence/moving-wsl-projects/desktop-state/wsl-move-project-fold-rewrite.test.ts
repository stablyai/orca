import { expect, it } from 'vitest'
import { addHostProjectGroups } from './wsl-move-project-fold-rewrite'

const scope = {
  inScope: () => false,
  repoInScope: (repoId: string) => repoId === 'moved',
  worktreeId: (id: string) => id,
  path: (value: string) => value,
  destinationHostId: 'runtime:env'
} as const
const projects = [
  { id: 'github:acme/app', sourceRepoIds: ['other', 'moved'] },
  { id: 'github:acme/docs', sourceRepoIds: ['other'] }
]

it('copies the fold of every header that holds a moved repo, and only those', () => {
  const folded = [
    'repo:moved',
    'repo:other',
    'project:github:acme/app',
    'project:github:acme/app::setup:moved',
    'project:github:acme/app::setup:other',
    'project:github:acme/docs',
    'project-group:G'
  ]
  const next = addHostProjectGroups(folded, scope, projects)
  expect(next).toEqual([
    ...folded,
    'repo:moved:host:runtime:env',
    'project:github:acme/app:host:runtime:env',
    'project:github:acme/app::setup:moved:host:runtime:env'
  ])
  expect(addHostProjectGroups(next ?? [], scope, projects)).toBeNull()
})
