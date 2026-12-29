import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { Project, ProjectHostSetup } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { resolveWorkspaceCreationTarget } from './project-host-workspace-target'

const REMOTE_SERVER_HOST = toRuntimeExecutionHostId('devbox-gpu')
const REMOTE_SSH_HOST = toSshExecutionHostId('prod-builder')

function makeRepo(overrides: Partial<Repo> & Pick<Repo, 'id' | 'path'>): Repo {
  return {
    displayName: overrides.id,
    badgeColor: '#666666',
    addedAt: 1,
    ...overrides
  }
}

function makeSetup(
  overrides: Partial<ProjectHostSetup> &
    Pick<ProjectHostSetup, 'id' | 'projectId' | 'hostId' | 'repoId' | 'path'>
): ProjectHostSetup {
  return {
    displayName: overrides.repoId,
    setupState: 'ready',
    setupMethod: 'imported-existing-folder',
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

describe('resolveWorkspaceCreationTarget', () => {
  const projectOrca: Project = {
    id: 'github:stablyai/orca',
    displayName: 'orca',
    badgeColor: '#111111',
    sourceRepoIds: ['repo-orca-local', 'repo-orca-remote', 'repo-orca-ssh'],
    createdAt: 1,
    updatedAt: 1
  }
  const actionableHostIds = new Set<ExecutionHostId>([
    LOCAL_EXECUTION_HOST_ID,
    REMOTE_SERVER_HOST,
    REMOTE_SSH_HOST
  ])

  it('preserves activeHostId in Automatic mode when local and remote hosts share a repo id', () => {
    const sharedLocal = makeRepo({
      id: 'shared-repo-id',
      path: '/Users/dev/orca',
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    const sharedRemote = makeRepo({
      id: 'shared-repo-id',
      path: '/home/dev/orca',
      executionHostId: REMOTE_SERVER_HOST
    })
    const sharedSetups = [
      makeSetup({
        id: 'shared-local-setup',
        projectId: projectOrca.id,
        hostId: LOCAL_EXECUTION_HOST_ID,
        repoId: 'shared-repo-id',
        path: sharedLocal.path
      }),
      makeSetup({
        id: 'shared-remote-setup',
        projectId: projectOrca.id,
        hostId: REMOTE_SERVER_HOST,
        repoId: 'shared-repo-id',
        path: sharedRemote.path
      })
    ]

    const result = resolveWorkspaceCreationTarget({
      eligibleRepos: [sharedLocal, sharedRemote],
      projects: [projectOrca],
      projectHostSetups: sharedSetups,
      activeRepoId: 'shared-repo-id',
      activeHostId: REMOTE_SERVER_HOST,
      focusedHostScope: 'all',
      preferredHostId: null,
      actionableHostIds
    })

    expect(result.status).toBe('ready')
    if (result.status === 'ready') {
      expect(result.target.hostId).toBe(REMOTE_SERVER_HOST)
      expect(result.target.projectHostSetupId).toBe('shared-remote-setup')
    }
  })

  it('keeps preferredHostId ahead of activeHostId when draftRepoId is shared across hosts', () => {
    const sharedLocal = makeRepo({
      id: 'shared-repo-id',
      path: '/Users/dev/orca',
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    const sharedRemote = makeRepo({
      id: 'shared-repo-id',
      path: '/home/dev/orca',
      executionHostId: REMOTE_SERVER_HOST
    })
    const sharedSetups = [
      makeSetup({
        id: 'shared-local-setup',
        projectId: projectOrca.id,
        hostId: LOCAL_EXECUTION_HOST_ID,
        repoId: 'shared-repo-id',
        path: sharedLocal.path
      }),
      makeSetup({
        id: 'shared-remote-setup',
        projectId: projectOrca.id,
        hostId: REMOTE_SERVER_HOST,
        repoId: 'shared-repo-id',
        path: sharedRemote.path
      })
    ]

    const result = resolveWorkspaceCreationTarget({
      eligibleRepos: [sharedLocal, sharedRemote],
      projects: [projectOrca],
      projectHostSetups: sharedSetups,
      draftRepoId: 'shared-repo-id',
      activeHostId: LOCAL_EXECUTION_HOST_ID,
      focusedHostScope: 'all',
      preferredHostId: REMOTE_SERVER_HOST,
      actionableHostIds
    })

    expect(result.status).toBe('ready')
    if (result.status === 'ready') {
      expect(result.target.hostId).toBe(REMOTE_SERVER_HOST)
      expect(result.target.projectHostSetupId).toBe('shared-remote-setup')
    }

    // When the preferred host is unreachable, the reachable copy of the same shared repo id must still win.
    const fallbackResult = resolveWorkspaceCreationTarget({
      eligibleRepos: [sharedLocal, sharedRemote],
      projects: [projectOrca],
      projectHostSetups: sharedSetups,
      draftRepoId: 'shared-repo-id',
      activeHostId: LOCAL_EXECUTION_HOST_ID,
      focusedHostScope: 'all',
      preferredHostId: REMOTE_SERVER_HOST,
      actionableHostIds: new Set<ExecutionHostId>([LOCAL_EXECUTION_HOST_ID])
    })

    expect(fallbackResult.status).toBe('ready')
    if (fallbackResult.status === 'ready') {
      expect(fallbackResult.target.hostId).toBe(LOCAL_EXECUTION_HOST_ID)
      expect(fallbackResult.target.projectHostSetupId).toBe('shared-local-setup')
    }
  })
})
