import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Project, ProjectHostSetup } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { resolveWorkspaceCreationTarget } from './project-host-workspace-target'

const PROJECT_ID = 'project:acme/app'
const RUNTIME_HOST: ExecutionHostId = 'runtime:hub-r'
const LOCAL_HOST: ExecutionHostId = 'local'

function makeRepo(id: string, path: string, executionHostId: ExecutionHostId): Repo {
  return {
    id,
    path,
    displayName: id,
    badgeColor: '#000',
    addedAt: 1,
    executionHostId
  }
}

function makeSetup(
  overrides: Partial<ProjectHostSetup> & Pick<ProjectHostSetup, 'id' | 'hostId' | 'repoId' | 'path'>
): ProjectHostSetup {
  return {
    projectId: PROJECT_ID,
    displayName: overrides.id,
    setupState: 'ready',
    setupMethod: 'imported-existing-folder',
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

describe('resolveWorkspaceCreationTarget', () => {
  it('routes an exact checkout pick by host and execution surface and fails closed when missing or unready', () => {
    const project: Project = {
      id: PROJECT_ID,
      displayName: 'app',
      badgeColor: '#000',
      sourceRepoIds: ['repo-a', 'repo-b', 'repo-local'],
      createdAt: 1,
      updatedAt: 1
    }
    const repoA = makeRepo('repo-a', '/home/me/repo', RUNTIME_HOST)
    const repoB = makeRepo('repo-b', '/home/me/repo', RUNTIME_HOST)
    const repoLocal = makeRepo('repo-local', '/home/me/repo', LOCAL_HOST)

    const setupA = makeSetup({
      id: 'setup-a',
      hostId: RUNTIME_HOST,
      executionHostId: 'ssh:host-a',
      connectionId: null,
      repoId: 'repo-a',
      path: '/home/me/repo'
    })
    const setupB = makeSetup({
      id: 'setup-b',
      hostId: RUNTIME_HOST,
      executionHostId: 'ssh:host-b',
      connectionId: null,
      repoId: 'repo-b',
      path: '/home/me/repo'
    })
    const localB = makeSetup({
      id: 'setup-b',
      hostId: LOCAL_HOST,
      repoId: 'repo-local',
      path: '/home/me/repo'
    })

    const baseInput = {
      eligibleRepos: [repoA, repoB, repoLocal],
      projects: [project],
      projectHostSetups: [setupA, setupB, localB],
      projectId: PROJECT_ID
    }

    const pickedNestedB = resolveWorkspaceCreationTarget({
      ...baseInput,
      hostId: RUNTIME_HOST,
      projectHostSetupId: 'setup-b',
      projectHostSetupHostId: RUNTIME_HOST
    })
    expect(pickedNestedB).toEqual({
      status: 'ready',
      target: {
        projectId: PROJECT_ID,
        hostId: RUNTIME_HOST,
        projectHostSetupId: 'setup-b',
        repoId: 'repo-b',
        repo: repoB,
        setup: setupB
      }
    })

    const pickedLocalB = resolveWorkspaceCreationTarget({
      ...baseInput,
      hostId: LOCAL_HOST,
      projectHostSetupId: 'setup-b',
      projectHostSetupHostId: LOCAL_HOST
    })
    expect(pickedLocalB).toEqual({
      status: 'ready',
      target: {
        projectId: PROJECT_ID,
        hostId: LOCAL_HOST,
        projectHostSetupId: 'setup-b',
        repoId: 'repo-local',
        repo: repoLocal,
        setup: localB
      }
    })

    expect(
      resolveWorkspaceCreationTarget({
        ...baseInput,
        hostId: RUNTIME_HOST,
        projectHostSetupId: 'setup-missing',
        projectHostSetupHostId: RUNTIME_HOST
      })
    ).toEqual({ status: 'unavailable', reason: 'setup-not-found' })

    expect(
      resolveWorkspaceCreationTarget({
        ...baseInput,
        projectHostSetups: [setupA, { ...setupB, setupState: 'setting-up' }, localB],
        hostId: RUNTIME_HOST,
        projectHostSetupId: 'setup-b',
        projectHostSetupHostId: RUNTIME_HOST
      })
    ).toEqual({ status: 'unavailable', reason: 'setup-not-ready' })
  })
})
