import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  UNRESOLVED_OWNER_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { normalizeDefaultWorktreeHostId } from '../../../../../shared/execution-host/default-worktree-host'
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

describe('normalizeDefaultWorktreeHostId', () => {
  it('canonicalizes valid hosts and rejects non-routable or runtime-owned SSH plumbing', () => {
    expect(normalizeDefaultWorktreeHostId('local')).toBe(LOCAL_EXECUTION_HOST_ID)
    expect(normalizeDefaultWorktreeHostId('runtime:wsl:Ubuntu')).toBe('runtime:wsl%3AUbuntu')
    expect(normalizeDefaultWorktreeHostId('ssh:prod-builder')).toBe(REMOTE_SSH_HOST)
    expect(normalizeDefaultWorktreeHostId(UNRESOLVED_OWNER_HOST_ID)).toBeNull()
    expect(normalizeDefaultWorktreeHostId('ssh:runtime-ssh-ephemeral-1')).toBeNull()
    expect(normalizeDefaultWorktreeHostId('ssh:machine-vm-1')).toBeNull()
    expect(normalizeDefaultWorktreeHostId('garbage')).toBeNull()
    expect(normalizeDefaultWorktreeHostId(null)).toBeNull()
  })
})

describe('legacy GHES project aliases', () => {
  it('resolves a saved port-bearing project id to a unique remote-only setup at that endpoint', () => {
    const repo = makeRepo({
      id: 'repo-remote-only',
      path: '/work/orca',
      gitRemoteIdentity: {
        canonicalKey: 'ghe.example/owner/repo',
        remoteName: 'origin',
        remoteUrl: 'https://ghe.example:8080/owner/repo.git'
      }
    })
    const setup = makeSetup({
      id: 'setup-remote-only',
      projectId: 'github:ghe.example/owner/repo',
      hostId: LOCAL_EXECUTION_HOST_ID,
      repoId: repo.id,
      path: repo.path
    })
    const result = resolveWorkspaceCreationTarget({
      eligibleRepos: [repo],
      projects: [
        {
          id: 'github:ghe.example:8080/owner/repo',
          displayName: 'repo',
          badgeColor: '#111',
          sourceRepoIds: [],
          createdAt: 1,
          updatedAt: 1
        }
      ],
      projectHostSetups: [setup],
      projectId: 'github:ghe.example:8080/owner/repo'
    })
    expect(result.status).toBe('ready')
    if (result.status === 'ready') {
      expect(result.target.repoId).toBe(repo.id)
      expect(result.target.projectId).toBe(setup.projectId)
    }
  })

  it('does not redirect a saved port-bearing project id to another endpoint', () => {
    const repo = makeRepo({
      id: 'repo-other-port',
      path: '/work/orca',
      gitRemoteIdentity: {
        canonicalKey: 'ghe.example/owner/repo',
        remoteName: 'origin',
        remoteUrl: 'https://ghe.example:8443/owner/repo.git'
      }
    })
    const result = resolveWorkspaceCreationTarget({
      eligibleRepos: [repo],
      projects: [
        {
          id: 'github:ghe.example:8080/owner/repo',
          displayName: 'repo',
          badgeColor: '#111',
          sourceRepoIds: [],
          createdAt: 1,
          updatedAt: 1
        }
      ],
      projectHostSetups: [
        makeSetup({
          id: 'setup-other-port',
          projectId: 'github:ghe.example/owner/repo',
          hostId: LOCAL_EXECUTION_HOST_ID,
          repoId: repo.id,
          path: repo.path
        })
      ],
      projectId: 'github:ghe.example:8080/owner/repo'
    })
    expect(result).toMatchObject({ status: 'unavailable', reason: 'project-has-no-ready-setup' })
  })

  it('fails closed when multiple project IDs claim the same proven endpoint', () => {
    const repo = makeRepo({
      id: 'repo-ambiguous',
      path: '/work/orca',
      gitRemoteIdentity: {
        canonicalKey: 'ghe.example/owner/repo',
        remoteName: 'origin',
        remoteUrl: 'https://ghe.example:8080/owner/repo.git'
      }
    })
    const result = resolveWorkspaceCreationTarget({
      eligibleRepos: [repo],
      projects: [
        {
          id: 'github:ghe.example:8080/owner/repo',
          displayName: 'repo',
          badgeColor: '#111',
          sourceRepoIds: [],
          createdAt: 1,
          updatedAt: 1
        }
      ],
      projectHostSetups: [
        makeSetup({
          id: 'setup-a',
          projectId: 'github:ghe.example/owner/repo',
          hostId: LOCAL_EXECUTION_HOST_ID,
          repoId: repo.id,
          path: repo.path
        }),
        makeSetup({
          id: 'setup-b',
          projectId: 'github:ghe.example:8080/owner/repo?duplicate',
          hostId: LOCAL_EXECUTION_HOST_ID,
          repoId: repo.id,
          path: repo.path
        })
      ],
      projectId: 'github:ghe.example:8080/owner/repo'
    })
    expect(result.status).toBe('unavailable')
  })
})

describe('resolveWorkspaceCreationTarget', () => {
  const projectOrca: Project = {
    id: 'github:stablyai/orca',
    displayName: 'orca',
    badgeColor: '#111111',
    sourceRepoIds: ['repo-orca-local', 'repo-orca-remote', 'repo-orca-ssh'],
    createdAt: 1,
    updatedAt: 1
  }
  const projectDocs: Project = {
    id: 'github:stablyai/docs',
    displayName: 'docs',
    badgeColor: '#222222',
    sourceRepoIds: ['repo-docs-local'],
    createdAt: 1,
    updatedAt: 1
  }

  const localOrcaRepo = makeRepo({
    id: 'repo-orca-local',
    path: '/Users/dev/orca',
    executionHostId: LOCAL_EXECUTION_HOST_ID
  })
  const remoteServerOrcaRepo = makeRepo({
    id: 'repo-orca-remote',
    path: '/home/dev/orca',
    executionHostId: REMOTE_SERVER_HOST
  })
  const remoteSshOrcaRepo = makeRepo({
    id: 'repo-orca-ssh',
    path: '/srv/orca',
    connectionId: 'prod-builder',
    executionHostId: REMOTE_SSH_HOST
  })
  const localDocsRepo = makeRepo({
    id: 'repo-docs-local',
    path: '/Users/dev/docs',
    executionHostId: LOCAL_EXECUTION_HOST_ID
  })

  const projects = [projectOrca, projectDocs]
  const eligibleRepos = [localOrcaRepo, remoteServerOrcaRepo, remoteSshOrcaRepo, localDocsRepo]
  const projectHostSetups = [
    makeSetup({
      id: 'setup-orca-local',
      projectId: projectOrca.id,
      hostId: LOCAL_EXECUTION_HOST_ID,
      repoId: localOrcaRepo.id,
      path: localOrcaRepo.path
    }),
    makeSetup({
      id: 'setup-orca-remote',
      projectId: projectOrca.id,
      hostId: REMOTE_SERVER_HOST,
      repoId: remoteServerOrcaRepo.id,
      path: remoteServerOrcaRepo.path
    }),
    makeSetup({
      id: 'setup-orca-ssh',
      projectId: projectOrca.id,
      hostId: REMOTE_SSH_HOST,
      repoId: remoteSshOrcaRepo.id,
      path: remoteSshOrcaRepo.path
    }),
    makeSetup({
      id: 'setup-docs-local',
      projectId: projectDocs.id,
      hostId: LOCAL_EXECUTION_HOST_ID,
      repoId: localDocsRepo.id,
      path: localDocsRepo.path
    })
  ]
  const actionableHostIds = new Set<ExecutionHostId>([
    LOCAL_EXECUTION_HOST_ID,
    REMOTE_SERVER_HOST,
    REMOTE_SSH_HOST
  ])

  it('retargets an active local repo to the saved default remote host for the same project', () => {
    const result = resolveWorkspaceCreationTarget({
      eligibleRepos,
      projects,
      projectHostSetups,
      activeRepoId: localOrcaRepo.id,
      activeHostId: LOCAL_EXECUTION_HOST_ID,
      focusedHostScope: 'all',
      preferredHostId: REMOTE_SERVER_HOST,
      actionableHostIds
    })

    expect(result.status).toBe('ready')
    if (result.status === 'ready') {
      expect(result.target.hostId).toBe(REMOTE_SERVER_HOST)
      expect(result.target.repoId).toBe(remoteServerOrcaRepo.id)
      expect(result.target.projectHostSetupId).toBe('setup-orca-remote')
    }
  })

  it('keeps explicit host pins ahead of the saved default host', () => {
    const result = resolveWorkspaceCreationTarget({
      eligibleRepos,
      projects,
      projectHostSetups,
      initialRepoId: localOrcaRepo.id,
      projectId: projectOrca.id,
      hostId: LOCAL_EXECUTION_HOST_ID,
      projectHostSetupId: 'setup-orca-local',
      projectHostSetupHostId: LOCAL_EXECUTION_HOST_ID,
      focusedHostScope: 'all',
      preferredHostId: REMOTE_SERVER_HOST,
      actionableHostIds
    })

    expect(result.status).toBe('ready')
    if (result.status === 'ready') {
      expect(result.target.hostId).toBe(LOCAL_EXECUTION_HOST_ID)
      expect(result.target.repoId).toBe(localOrcaRepo.id)
    }
  })

  it('falls back cleanly when the active project is not set up on the saved default host', () => {
    const result = resolveWorkspaceCreationTarget({
      eligibleRepos,
      projects,
      projectHostSetups,
      activeRepoId: localDocsRepo.id,
      activeHostId: LOCAL_EXECUTION_HOST_ID,
      focusedHostScope: 'all',
      preferredHostId: REMOTE_SERVER_HOST,
      actionableHostIds
    })

    expect(result.status).toBe('ready')
    if (result.status === 'ready') {
      expect(result.target.projectId).toBe(projectDocs.id)
      expect(result.target.hostId).toBe(LOCAL_EXECUTION_HOST_ID)
      expect(result.target.repoId).toBe(localDocsRepo.id)
    }
  })

  it('selects a repo on the saved default host when no active repo is set', () => {
    const result = resolveWorkspaceCreationTarget({
      eligibleRepos,
      projects,
      projectHostSetups,
      activeRepoId: null,
      focusedHostScope: 'all',
      preferredHostId: REMOTE_SSH_HOST,
      actionableHostIds
    })

    expect(result.status).toBe('ready')
    if (result.status === 'ready') {
      expect(result.target.hostId).toBe(REMOTE_SSH_HOST)
      expect(result.target.repoId).toBe(remoteSshOrcaRepo.id)
    }
  })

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
