import { expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { resolveProjectGitMemberPath, type MemberStore } from './project-member-source'

it('resolves only the requested Git member and enforces its host binding', () => {
  const root: Repo = {
    id: 'root',
    displayName: 'Root',
    path: '/src',
    badgeColor: 'blue',
    addedAt: 0,
    kind: 'folder'
  }
  const timestamps = { createdAt: 0, updatedAt: 0 }
  const store: MemberStore = {
    getRepo: () => undefined,
    getProjectHostSetups: () => [
      {
        ...timestamps,
        id: 'setup',
        projectId: 'project',
        hostId: 'local',
        repoId: root.id,
        displayName: root.displayName,
        path: root.path,
        setupState: 'ready',
        setupMethod: 'imported-existing-folder'
      }
    ],
    getProjects: () => [
      {
        ...timestamps,
        id: 'project',
        displayName: 'Project',
        sourceRepoIds: [root.id],
        badgeColor: 'blue',
        members: [
          { id: 'old', displayName: 'Old', kind: 'git', repoId: 'removed' },
          {
            id: 'other',
            displayName: 'Remote',
            kind: 'git',
            sourcePath: '/src/other',
            sourceHostId: 'ssh:other'
          },
          {
            id: 'api',
            displayName: 'API',
            kind: 'git',
            sourcePath: '/src/api',
            sourceHostId: 'local'
          },
          {
            id: 'docs',
            displayName: 'Docs',
            kind: 'folder',
            sourcePath: '/src/docs',
            sourceHostId: 'local'
          }
        ]
      }
    ]
  }
  expect(resolveProjectGitMemberPath(store, root, 'api')).toBe('/src/api')
  expect(resolveProjectGitMemberPath(store, root, 'docs')).toBeNull()
  expect(resolveProjectGitMemberPath(store, root, 'missing')).toBeNull()
  expect(() => resolveProjectGitMemberPath(store, root, 'other')).toThrow('not bound to this host')
  expect(() => resolveProjectGitMemberPath(store, root, 'old')).toThrow('not registered')
})
