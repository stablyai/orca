import { expect, it } from 'vitest'
import type { Project, ProjectHostSetup } from '../../shared/project/project-types'
import { selectProjectGitMemberIds } from './worktree-project-members'

it('uses the selected host’s linked paths and refuses a name that also identifies another repo', () => {
  const project: Project = {
    id: 'bundle',
    displayName: 'Bundle',
    kind: 'folder',
    badgeColor: '#737373',
    sourceRepoIds: ['root'],
    createdAt: 1,
    updatedAt: 1,
    members: [
      {
        id: 'backend',
        displayName: 'Backend',
        kind: 'git',
        repoId: 'api',
        sourcePath: 'C:/old/checkout'
      },
      { id: 'frontend', displayName: 'api', kind: 'git', sourcePath: 'C:/bundle/web' }
    ]
  }
  const setup: ProjectHostSetup = {
    id: 'setup',
    projectId: 'bundle',
    hostId: 'local',
    repoId: 'root',
    path: 'C:/bundle',
    displayName: 'Bundle',
    kind: 'folder',
    setupState: 'ready',
    setupMethod: 'legacy-repo',
    createdAt: 1,
    updatedAt: 1
  }
  const choose = (...names: string[]) =>
    selectProjectGitMemberIds(names, project, setup, [
      { id: 'api', path: 'C:/bundle/services/api' },
      { id: 'api', path: 'C:/other/api', executionHostId: 'ssh:elsewhere' }
    ])

  expect(choose('c:\\bundle\\services\\api', './services/API')).toEqual(['backend'])
  expect(() => choose('C:/other/api')).toThrow()
  expect(() => choose('C:/old/checkout')).toThrow()
  expect(() => choose('api')).toThrow()
  expect(choose('id:api')).toEqual(['backend'])
  expect(choose('id:frontend')).toEqual(['frontend'])

  const posix = { ...setup, path: '/bundle' }
  const repos = [{ id: 'api', path: '/bundle/services/API' }]
  expect(selectProjectGitMemberIds(['./services/API'], project, posix, repos)).toEqual(['backend'])
  expect(() => selectProjectGitMemberIds(['./services/api'], project, posix, repos)).toThrow()
})
