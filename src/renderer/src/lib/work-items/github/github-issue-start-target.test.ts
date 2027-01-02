import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import { runtimeEnvironmentStatusFromSnapshot } from '#shared/remote-runtime/host-status/runtime-host-status'
import { RUNTIME_PROTOCOL_VERSION } from '#shared/remote-runtime/protocol/protocol-version'
import type { SshConnectionState } from '#shared/remote-runtime/ssh/ssh-types'
import type { Repo } from '#shared/repository/repo-types'
import { withoutRemovedProject } from '@/components/start-page/start-page-resume'
import { resolveInitialWorkspaceRunSeed } from '@/hooks/composer-state/composer-decisions'
import { resolveWorkspaceCreationTarget } from '@/lib/workspace/creation/project-host-workspace-target'
import { getTaskPageRepoSourceContext } from '@/lib/work-items/task-repo-source-context'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  buildDefaultGitHubIssueProjectOptions,
  getComposerActionableHostIds,
  resolveGitHubWorkItemComposerStartTarget,
  resolveGitHubWorkItemDirectStartRepoId
} from './github-issue-start-target'

const SSH_HOST = toSshExecutionHostId('devbox')
const RUNTIME_HOST = toRuntimeExecutionHostId('env-remote')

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

describe('resolveGitHubWorkItemComposerStartTarget', () => {
  const homeRepo = makeRepo({
    id: 'repo-home',
    path: '/Users/dev/home-repo',
    displayName: 'Home Repo',
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    gitRemoteIdentity: {
      canonicalKey: 'github.com/acme/home-repo',
      remoteName: 'origin',
      remoteUrl: 'https://github.com/acme/home-repo.git'
    }
  })
  const apiRepo = makeRepo({
    id: 'repo-api',
    path: '/Users/dev/api',
    displayName: 'API',
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    gitRemoteIdentity: {
      canonicalKey: 'github.com/acme/api',
      remoteName: 'origin',
      remoteUrl: 'https://github.com/acme/api.git'
    }
  })
  const projects: Project[] = [
    {
      id: 'github:acme/home-repo',
      displayName: 'Home Repo',
      badgeColor: '#111111',
      providerIdentity: { provider: 'github', owner: 'acme', repo: 'home-repo' },
      sourceRepoIds: [homeRepo.id],
      createdAt: 1,
      updatedAt: 1
    },
    {
      id: 'github:acme/api',
      displayName: 'API',
      badgeColor: '#222222',
      providerIdentity: { provider: 'github', owner: 'acme', repo: 'api' },
      sourceRepoIds: [apiRepo.id],
      createdAt: 1,
      updatedAt: 1
    }
  ]
  const setups: ProjectHostSetup[] = [
    makeSetup({
      id: 'setup-home',
      projectId: 'github:acme/home-repo',
      hostId: LOCAL_EXECUTION_HOST_ID,
      repoId: homeRepo.id,
      path: homeRepo.path
    }),
    makeSetup({
      id: 'setup-api',
      projectId: 'github:acme/api',
      hostId: LOCAL_EXECUTION_HOST_ID,
      repoId: apiRepo.id,
      path: apiRepo.path
    })
  ]

  it('preselects the configured Home Repo over the issue taskSourceContext when opening the composer for a GitHub issue', () => {
    const issue = {
      type: 'issue' as const,
      number: 103598,
      repoId: apiRepo.id,
      url: 'https://github.com/acme/api/issues/103598'
    }
    const taskSourceContext = getTaskPageRepoSourceContext(apiRepo, 'github')
    const startTarget = resolveGitHubWorkItemComposerStartTarget({
      item: issue,
      repos: [homeRepo, apiRepo],
      projectHostSetups: setups,
      settings: { defaultGitHubIssueRepoId: homeRepo.id }
    })

    expect(startTarget.initialRepoId).toBe(homeRepo.id)
    expect(startTarget.initialWorkspaceTarget).toEqual({
      projectId: 'github:acme/home-repo',
      hostId: LOCAL_EXECUTION_HOST_ID,
      projectHostSetupId: 'setup-home'
    })

    // Confirm composer initialization picks Home Repo instead of the issue's own taskSourceContext repo.
    const initialRunSeed = resolveInitialWorkspaceRunSeed({
      initialWorkspaceTarget: startTarget.initialWorkspaceTarget,
      initialTaskSourceContext: taskSourceContext
    })
    const resolution = resolveWorkspaceCreationTarget({
      eligibleRepos: [homeRepo, apiRepo],
      projects,
      projectHostSetups: setups,
      initialRepoId: startTarget.initialRepoId,
      projectId: initialRunSeed.projectId,
      hostId: initialRunSeed.hostId,
      projectHostSetupId: initialRunSeed.projectHostSetupId,
      projectHostSetupHostId: initialRunSeed.hostId
    })

    expect(resolution.status).toBe('ready')
    if (resolution.status === 'ready') {
      expect(resolution.target.repoId).toBe(homeRepo.id)
      expect(resolution.target.projectId).toBe('github:acme/home-repo')
    }
  })

  it('keeps pull requests on their own repository even when a default project is configured', () => {
    const pr = {
      type: 'pr' as const,
      number: 99,
      repoId: apiRepo.id,
      url: 'https://github.com/acme/api/pull/99'
    }
    const startTarget = resolveGitHubWorkItemComposerStartTarget({
      item: pr,
      repos: [homeRepo, apiRepo],
      projectHostSetups: setups,
      settings: { defaultGitHubIssueRepoId: homeRepo.id }
    })

    expect(startTarget).toEqual({
      initialRepoId: apiRepo.id,
      initialWorkspaceTarget: undefined
    })
  })

  it('falls back cleanly to the issue own repository when the configured default project was removed', () => {
    const issue = {
      type: 'issue' as const,
      number: 103598,
      repoId: apiRepo.id,
      url: 'https://github.com/acme/api/issues/103598'
    }
    const startTarget = resolveGitHubWorkItemComposerStartTarget({
      item: issue,
      repos: [apiRepo],
      projectHostSetups: [setups[1]],
      settings: { defaultGitHubIssueRepoId: homeRepo.id }
    })

    expect(startTarget).toEqual({
      initialRepoId: apiRepo.id,
      initialWorkspaceTarget: undefined
    })
  })

  it('excludes blocked and disconnected configured hosts when resolving the optional default project', () => {
    const blockedRuntimeRepo = makeRepo({
      id: 'repo-blocked-runtime',
      path: '/srv/blocked',
      displayName: 'Blocked Runtime',
      executionHostId: RUNTIME_HOST
    })
    const sshRepo = makeRepo({
      id: 'repo-ssh',
      path: '/srv/ssh',
      displayName: 'SSH Repo',
      connectionId: 'devbox',
      executionHostId: SSH_HOST
    })
    const issue = {
      type: 'issue' as const,
      number: 103598,
      repoId: apiRepo.id,
      url: 'https://github.com/acme/api/issues/103598'
    }
    const blockedStatuses: RuntimeStatuses = new Map([
      [
        'env-remote',
        runtimeEnvironmentStatusFromSnapshot({
          environmentId: 'env-remote',
          pairingRevision: 1,
          sequence: 1,
          checkedAt: 1,
          transport: 'ready',
          verification: 'blocked',
          blockedReason: 'incompatible',
          status: null
        })
      ]
    ])
    const liveStatuses: RuntimeStatuses = new Map([
      [
        'env-remote',
        runtimeEnvironmentStatusFromSnapshot({
          environmentId: 'env-remote',
          pairingRevision: 1,
          sequence: 1,
          checkedAt: 1,
          transport: 'ready',
          verification: 'verified',
          status: {
            runtimeId: 'rt-remote',
            rendererGraphEpoch: 1,
            graphStatus: 'ready',
            authoritativeWindowId: 1,
            liveTabCount: 0,
            liveLeafCount: 0,
            hostPlatform: 'linux',
            runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION
          }
        })
      ]
    ])
    const baseState = {
      repos: [apiRepo, blockedRuntimeRepo, sshRepo],
      settings: null,
      sshTargetLabels: new Map([['devbox', 'Devbox']]),
      sshConnectionStates: new Map<string, SshConnectionState>([
        [
          'devbox',
          {
            targetId: 'devbox',
            status: 'disconnected',
            error: null,
            reconnectAttempt: 0
          }
        ]
      ]),
      runtimeEnvironments: [
        {
          id: 'env-remote',
          name: 'Remote Server',
          createdAt: 1,
          updatedAt: 1,
          lastUsedAt: null,
          runtimeId: null,
          endpoints: [],
          preferredEndpointId: 'ep-1'
        }
      ]
    }

    const blockedHostIds = getComposerActionableHostIds(baseState, blockedStatuses)
    expect(blockedHostIds.has(RUNTIME_HOST)).toBe(false)
    expect(blockedHostIds.has(SSH_HOST)).toBe(false)
    expect(
      resolveGitHubWorkItemComposerStartTarget({
        item: issue,
        repos: baseState.repos,
        projectHostSetups: [],
        settings: { defaultGitHubIssueRepoId: blockedRuntimeRepo.id },
        actionableHostIds: blockedHostIds
      })
    ).toEqual({
      initialRepoId: apiRepo.id,
      initialWorkspaceTarget: undefined
    })

    const liveHostIds = getComposerActionableHostIds(baseState, liveStatuses)
    expect(liveHostIds.has(RUNTIME_HOST)).toBe(true)
    expect(
      resolveGitHubWorkItemComposerStartTarget({
        item: issue,
        repos: baseState.repos,
        projectHostSetups: [],
        settings: { defaultGitHubIssueRepoId: blockedRuntimeRepo.id },
        actionableHostIds: liveHostIds
      }).initialRepoId
    ).toBe(blockedRuntimeRepo.id)
  })
})

describe('buildDefaultGitHubIssueProjectOptions', () => {
  it('lists visible eligible repos sorted alphabetically, deduplicates host twins, and classifies unavailable saved ids', () => {
    const localHome = makeRepo({
      id: 'home-twin',
      path: '/Users/dev/home',
      displayName: 'Home Repo',
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    const remoteHome = makeRepo({
      id: 'home-twin',
      path: '/srv/home',
      displayName: 'Home Repo',
      executionHostId: SSH_HOST
    })
    const alphaRepo = makeRepo({
      id: 'repo-alpha',
      path: '/Users/dev/alpha',
      displayName: 'Alpha',
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    const hiddenRepo = makeRepo({
      id: 'repo-hidden',
      path: '/Users/dev/hidden',
      displayName: 'Secret Repo',
      hiddenAt: 1_700_000_000_000,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })

    const withMissing = buildDefaultGitHubIssueProjectOptions({
      repos: [remoteHome, localHome, alphaRepo, hiddenRepo],
      savedRepoId: 'deleted-id'
    })
    expect(withMissing.options.map((entry) => entry.repo.id)).toEqual(['repo-alpha', 'home-twin'])
    expect(withMissing.options[1].repo).toBe(localHome)
    expect(withMissing.unavailableSavedRepo).toEqual({
      id: 'deleted-id',
      displayName: null
    })

    const withHidden = buildDefaultGitHubIssueProjectOptions({
      repos: [remoteHome, localHome, alphaRepo, hiddenRepo],
      savedRepoId: hiddenRepo.id
    })
    expect(withHidden.unavailableSavedRepo).toEqual({
      id: hiddenRepo.id,
      displayName: 'Secret Repo'
    })

    const withValid = buildDefaultGitHubIssueProjectOptions({
      repos: [remoteHome, localHome, alphaRepo, hiddenRepo],
      savedRepoId: 'home-twin'
    })
    expect(withValid.unavailableSavedRepo).toBeNull()
  })
})

describe('resolveGitHubWorkItemDirectStartRepoId', () => {
  it('uses the default project when uniquely owned and falls back for host twins or pull requests', () => {
    const homeRepo = makeRepo({
      id: 'repo-home',
      path: '/Users/dev/home',
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    const apiRepo = makeRepo({
      id: 'repo-api',
      path: '/Users/dev/api',
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    const remoteHomeTwin = makeRepo({
      id: 'repo-home',
      path: '/srv/home',
      executionHostId: SSH_HOST
    })
    const issue = {
      type: 'issue' as const,
      number: 5,
      repoId: apiRepo.id,
      url: 'https://github.com/acme/api/issues/5'
    }
    const pr = {
      type: 'pr' as const,
      number: 6,
      repoId: apiRepo.id,
      url: 'https://github.com/acme/api/pull/6'
    }

    expect(
      resolveGitHubWorkItemDirectStartRepoId({
        item: issue,
        repos: [homeRepo, apiRepo],
        projectHostSetups: [],
        settings: { defaultGitHubIssueRepoId: homeRepo.id }
      })
    ).toBe(homeRepo.id)

    expect(
      resolveGitHubWorkItemDirectStartRepoId({
        item: pr,
        repos: [homeRepo, apiRepo],
        projectHostSetups: [],
        settings: { defaultGitHubIssueRepoId: homeRepo.id }
      })
    ).toBe(apiRepo.id)

    expect(
      resolveGitHubWorkItemDirectStartRepoId({
        item: issue,
        repos: [homeRepo, remoteHomeTwin, apiRepo],
        projectHostSetups: [],
        settings: { defaultGitHubIssueRepoId: homeRepo.id }
      })
    ).toBe(apiRepo.id)
  })

  it('falls back to the issue repo when the saved default belongs to an unavailable SSH or runtime host', () => {
    const apiRepo = makeRepo({
      id: 'repo-api',
      path: '/Users/dev/api',
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    const sshHomeRepo = makeRepo({
      id: 'repo-ssh-home',
      path: '/srv/home',
      connectionId: 'devbox',
      executionHostId: SSH_HOST
    })
    const localFolderHomeRepo = makeRepo({
      id: 'repo-local-folder-home',
      path: '/Users/dev/local-folder-home',
      kind: 'folder',
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    const sshFolderHomeRepo = makeRepo({
      id: 'repo-ssh-folder-home',
      path: '/srv/folder-home',
      kind: 'folder',
      connectionId: 'devbox',
      executionHostId: SSH_HOST
    })
    const runtimeHomeRepo = makeRepo({
      id: 'repo-runtime-home',
      path: '/srv/runtime-home',
      executionHostId: RUNTIME_HOST
    })
    const nestedSshRuntimeRepo = makeRepo({
      id: 'repo-nested-ssh-home',
      path: '/srv/nested-ssh',
      connectionId: 'devbox',
      executionHostId: RUNTIME_HOST
    })
    const nestedSshFolderRepo = makeRepo({
      id: 'repo-nested-ssh-folder',
      path: '/srv/nested-ssh-folder',
      kind: 'folder',
      connectionId: 'devbox',
      executionHostId: RUNTIME_HOST
    })
    const issue = {
      type: 'issue' as const,
      number: 11,
      repoId: apiRepo.id,
      url: 'https://github.com/acme/api/issues/11'
    }
    const disconnectedSsh = new Map<string, SshConnectionState>([
      [
        'devbox',
        {
          targetId: 'devbox',
          status: 'disconnected',
          error: null,
          reconnectAttempt: 0
        }
      ]
    ])
    const disconnectedSshWithCachedPlatform = new Map<string, SshConnectionState>([
      [
        'devbox',
        {
          targetId: 'devbox',
          status: 'disconnected',
          error: null,
          reconnectAttempt: 0,
          remotePlatform: 'linux'
        }
      ]
    ])
    const connectedSsh = new Map<string, SshConnectionState>([
      [
        'devbox',
        {
          targetId: 'devbox',
          status: 'connected',
          error: null,
          reconnectAttempt: 0,
          remotePlatform: 'linux'
        }
      ]
    ])
    const emptyStatuses: RuntimeStatuses = new Map()
    const cachedPlatformDisconnectedStatuses: RuntimeStatuses = new Map([
      [
        'env-remote',
        {
          checkedAt: 2,
          status: {
            runtimeId: 'rt-remote',
            rendererGraphEpoch: 1,
            graphStatus: 'ready',
            authoritativeWindowId: 1,
            liveTabCount: 0,
            liveLeafCount: 0,
            hostPlatform: 'linux',
            runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION
          },
          snapshot: {
            environmentId: 'env-remote',
            pairingRevision: 1,
            sequence: 2,
            checkedAt: 2,
            transport: 'disconnected',
            verification: 'verified',
            status: {
              runtimeId: 'rt-remote',
              rendererGraphEpoch: 1,
              graphStatus: 'ready',
              authoritativeWindowId: 1,
              liveTabCount: 0,
              liveLeafCount: 0,
              hostPlatform: 'linux',
              protocolVersion: 1
            }
          }
        }
      ]
    ])
    const readyStatuses: RuntimeStatuses = new Map([
      [
        'env-remote',
        runtimeEnvironmentStatusFromSnapshot({
          environmentId: 'env-remote',
          pairingRevision: 1,
          sequence: 1,
          checkedAt: 1,
          transport: 'ready',
          verification: 'verified',
          status: {
            runtimeId: 'rt-remote',
            rendererGraphEpoch: 1,
            graphStatus: 'ready',
            authoritativeWindowId: 1,
            liveTabCount: 0,
            liveLeafCount: 0,
            hostPlatform: 'linux',
            runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION
          }
        })
      ]
    ])

    // Direct SSH repos are refused by local worktree creation IPC (SshHostNotServedError), even when connected.
    expect(
      resolveGitHubWorkItemDirectStartRepoId({
        item: issue,
        repos: [sshHomeRepo, apiRepo],
        projectHostSetups: [],
        settings: { defaultGitHubIssueRepoId: sshHomeRepo.id },
        hostFactsState: {
          sshConnectionStates: disconnectedSsh,
          sshStateByEnvironment: new Map()
        },
        runtimeStatusByEnvironmentId: emptyStatuses
      })
    ).toBe(apiRepo.id)

    expect(
      resolveGitHubWorkItemDirectStartRepoId({
        item: issue,
        repos: [sshHomeRepo, apiRepo],
        projectHostSetups: [],
        settings: { defaultGitHubIssueRepoId: sshHomeRepo.id },
        hostFactsState: {
          sshConnectionStates: connectedSsh,
          sshStateByEnvironment: new Map()
        },
        runtimeStatusByEnvironmentId: emptyStatuses
      })
    ).toBe(apiRepo.id)

    // Direct SSH folder projects also hit SshHostNotServedError during direct-launch agent preflight.
    expect(
      resolveGitHubWorkItemDirectStartRepoId({
        item: issue,
        repos: [sshFolderHomeRepo, apiRepo],
        projectHostSetups: [],
        settings: { defaultGitHubIssueRepoId: sshFolderHomeRepo.id },
        hostFactsState: {
          sshConnectionStates: connectedSsh,
          sshStateByEnvironment: new Map()
        },
        runtimeStatusByEnvironmentId: emptyStatuses
      })
    ).toBe(apiRepo.id)

    // Local folder projects remain eligible for direct starts.
    expect(
      resolveGitHubWorkItemDirectStartRepoId({
        item: issue,
        repos: [localFolderHomeRepo, apiRepo],
        projectHostSetups: [],
        settings: { defaultGitHubIssueRepoId: localFolderHomeRepo.id },
        hostFactsState: {
          sshConnectionStates: new Map(),
          sshStateByEnvironment: new Map()
        },
        runtimeStatusByEnvironmentId: emptyStatuses
      })
    ).toBe(localFolderHomeRepo.id)

    // Disconnected direct SSH folder projects fall back even when remotePlatform is cached.
    expect(
      resolveGitHubWorkItemDirectStartRepoId({
        item: issue,
        repos: [sshFolderHomeRepo, apiRepo],
        projectHostSetups: [],
        settings: { defaultGitHubIssueRepoId: sshFolderHomeRepo.id },
        hostFactsState: {
          sshConnectionStates: disconnectedSshWithCachedPlatform,
          sshStateByEnvironment: new Map()
        },
        runtimeStatusByEnvironmentId: emptyStatuses
      })
    ).toBe(apiRepo.id)

    // Nested SSH repos (Git and folder) on a live runtime host remain rejected.
    expect(
      resolveGitHubWorkItemDirectStartRepoId({
        item: issue,
        repos: [nestedSshRuntimeRepo, apiRepo],
        projectHostSetups: [],
        settings: { defaultGitHubIssueRepoId: nestedSshRuntimeRepo.id },
        hostFactsState: {
          sshConnectionStates: new Map(),
          sshStateByEnvironment: new Map([
            [
              'env-remote',
              {
                connectionStates: connectedSsh,
                targetLabels: new Map(),
                targetGenerations: new Map(),
                removedTargetLabels: new Map(),
                targetsHydrated: true
              }
            ]
          ])
        },
        runtimeStatusByEnvironmentId: readyStatuses
      })
    ).toBe(apiRepo.id)

    expect(
      resolveGitHubWorkItemDirectStartRepoId({
        item: issue,
        repos: [nestedSshFolderRepo, apiRepo],
        projectHostSetups: [],
        settings: { defaultGitHubIssueRepoId: nestedSshFolderRepo.id },
        hostFactsState: {
          sshConnectionStates: new Map(),
          sshStateByEnvironment: new Map([
            [
              'env-remote',
              {
                connectionStates: connectedSsh,
                targetLabels: new Map(),
                targetGenerations: new Map(),
                removedTargetLabels: new Map(),
                targetsHydrated: true
              }
            ]
          ])
        },
        runtimeStatusByEnvironmentId: readyStatuses
      })
    ).toBe(apiRepo.id)

    // Runtime server that has never answered OR lost contact after caching hostPlatform falls back cleanly.
    expect(
      resolveGitHubWorkItemDirectStartRepoId({
        item: issue,
        repos: [runtimeHomeRepo, apiRepo],
        projectHostSetups: [],
        settings: { defaultGitHubIssueRepoId: runtimeHomeRepo.id },
        hostFactsState: {
          sshConnectionStates: new Map(),
          sshStateByEnvironment: new Map()
        },
        runtimeStatusByEnvironmentId: emptyStatuses
      })
    ).toBe(apiRepo.id)

    expect(
      resolveGitHubWorkItemDirectStartRepoId({
        item: issue,
        repos: [runtimeHomeRepo, apiRepo],
        projectHostSetups: [],
        settings: { defaultGitHubIssueRepoId: runtimeHomeRepo.id },
        hostFactsState: {
          sshConnectionStates: new Map(),
          sshStateByEnvironment: new Map()
        },
        runtimeStatusByEnvironmentId: cachedPlatformDisconnectedStatuses
      })
    ).toBe(apiRepo.id)

    expect(
      resolveGitHubWorkItemDirectStartRepoId({
        item: issue,
        repos: [runtimeHomeRepo, apiRepo],
        projectHostSetups: [],
        settings: { defaultGitHubIssueRepoId: runtimeHomeRepo.id },
        hostFactsState: {
          sshConnectionStates: new Map(),
          sshStateByEnvironment: new Map()
        },
        runtimeStatusByEnvironmentId: readyStatuses
      })
    ).toBe(runtimeHomeRepo.id)
  })
})

describe('withoutRemovedProject', () => {
  it('keeps a linked GitHub issue and drops a linked GitHub PR when the saved project is removed', () => {
    const apiRepo = makeRepo({
      id: 'repo-api',
      path: '/Users/dev/api',
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    const issueContext = getTaskPageRepoSourceContext(apiRepo, 'github')
    const baseResumed = {
      places: {},
      command: '',
      projectless: false,
      choices: { note: '', autoName: true, autoNote: false }
    }

    const issueDraft = withoutRemovedProject(
      {
        initialRepoId: 'removed-home-repo',
        prefilledName: 'fix-auth',
        linkedWorkItem: {
          provider: 'github',
          type: 'issue',
          number: 42,
          title: 'Fix auth',
          url: 'https://github.com/acme/api/issues/42',
          repoId: apiRepo.id
        },
        taskSourceContext: issueContext,
        resumed: baseResumed
      },
      [apiRepo]
    )
    expect(issueDraft.linkedWorkItem).toMatchObject({
      provider: 'github',
      type: 'issue',
      number: 42
    })
    expect(issueDraft.taskSourceContext).toEqual(issueContext)

    const prDraft = withoutRemovedProject(
      {
        initialRepoId: 'removed-home-repo',
        prefilledName: 'review-pr',
        linkedWorkItem: {
          provider: 'github',
          type: 'pr',
          number: 99,
          title: 'Review PR',
          url: 'https://github.com/acme/api/pull/99',
          repoId: apiRepo.id
        },
        taskSourceContext: issueContext,
        resumed: baseResumed
      },
      [apiRepo]
    )
    expect(prDraft.linkedWorkItem).toBeUndefined()
    expect(prDraft.taskSourceContext).toBeUndefined()
  })
})
