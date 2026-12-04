import { describe, expect, it } from 'vitest'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type {
  SshConnectionState,
  SshProviderEpoch
} from '../../../../../shared/remote-runtime/ssh/ssh-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { DetectedWorktree } from '../../../../../shared/worktree/types'
import {
  claimHostCatalogFence,
  withHostCatalogIdentity,
  type HostCatalogIdentity
} from '@/store/host-catalog/host-catalog-fence'
import { advanceRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { worktreeCatalogVersionKey } from '@/store/slices/worktrees/listing/worktree-catalog-version-state'
import { automationAuthorityCatalogKey } from '../hosts/automation-host-catalog-types'
import type { WorktreeCatalogAuthority } from '@/store/slices/worktrees/listing/worktree-slice-types'
import type { AutomationCreateDestination } from './automation-create-destination'
import {
  automationEditWorktreeFetchOptions,
  resolveAutomationTargetAbsenceStatus,
  resolveAutomationWorkspaceStatus,
  type WorktreeCatalogConfirmationState
} from './automation-workspace-availability'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: branded SshProviderEpoch value for test fixtures.
const EPOCH_1 = 'epoch-1' as SshProviderEpoch

function makeDestination(
  kind: 'local' | 'ssh' | 'runtime',
  id = 'target-1'
): AutomationCreateDestination {
  const authority =
    kind === 'runtime'
      ? { kind: 'runtime' as const, environmentId: id, pairingRevision: 1 }
      : { kind: 'desktop' as const }
  const selector =
    kind === 'ssh' ? { kind: 'ssh' as const, targetId: id } : { kind: 'self' as const }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only inspect authority and destination.selector.
  return {
    authority,
    destination: { selector }
  } as unknown as AutomationCreateDestination
}

function makeConnectedSsh(targetId: string, connectionGeneration: number): SshConnectionState {
  return {
    targetId,
    status: 'connected',
    error: null,
    reconnectAttempt: 0,
    providerEpoch: EPOCH_1,
    connectionGeneration
  }
}

const LOCAL_REPO: Repo = {
  id: 'repo-twin',
  path: '/local/app',
  displayName: 'app',
  badgeColor: '',
  addedAt: 1
}

const SSH_REPO: Repo = {
  id: 'repo-twin',
  path: '/srv/app',
  displayName: 'app',
  badgeColor: '',
  addedAt: 1,
  connectionId: 'prod-ssh',
  executionHostId: 'ssh:prod-ssh'
}

const HIDDEN_WORKTREE: DetectedWorktree = {
  id: 'repo-twin::/srv/app/wt-hidden',
  repoId: 'repo-twin',
  path: '/srv/app/wt-hidden',
  head: 'abc123',
  branch: 'refs/heads/hidden',
  isBare: false,
  isMainWorktree: false,
  displayName: 'wt-hidden',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 1,
  hostId: 'ssh:prod-ssh',
  ownership: 'external',
  selectedCheckout: false,
  visible: false
}

const LOCAL_CATALOG_IDENTITY: HostCatalogIdentity = {
  target: { kind: 'local' },
  identity: {
    route: { target: { kind: 'local' }, at: 'local' },
    pairingRevision: undefined,
    runtimeConnectionGeneration: null,
    sshTargetConnectionGeneration: null
  },
  sshStateGeneration: null
}

function makeReadyRuntimeStatus(environmentId: string): RuntimeEnvironmentStatus {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only inspect snapshot verification/transport and status.graphStatus.
  return {
    checkedAt: 1,
    status: { graphStatus: 'ready' } as RuntimeEnvironmentStatus['status'],
    snapshot: {
      environmentId,
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 1,
      status: { graphStatus: 'ready' } as RuntimeEnvironmentStatus['status'],
      verification: 'verified',
      transport: 'ready'
    }
  }
}

function makeFolderWorkspace(
  id: string,
  executionHostId?: FolderWorkspace['executionHostId']
): FolderWorkspace {
  return {
    id,
    projectGroupId: 'group-1',
    name: id,
    folderPath: `/folders/${id}`,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    createdAt: 1,
    updatedAt: 1,
    ...(executionHostId ? { executionHostId } : {})
  }
}

function emptyCatalogState(
  overrides: Partial<WorktreeCatalogConfirmationState> = {}
): WorktreeCatalogConfirmationState {
  return {
    repos: [LOCAL_REPO, SSH_REPO],
    projectGroups: [],
    folderWorkspaces: [],
    worktreesByRepo: {},
    detectedWorktreesByRepo: {},
    worktreeCatalogAuthorityByRepoHost: {},
    sshConnectionStates: new Map(),
    runtimeEnvironments: [],
    removedRuntimeEnvironmentIds: new Set<string>(),
    repoCatalogByHost: {},
    folderWorkspaceCatalogByHost: {},
    ...overrides
  }
}

describe('automationEditWorktreeFetchOptions (host-qualified edit refresh)', () => {
  it('targets direct SSH host even when a local twin shares the same projectId', () => {
    expect(
      automationEditWorktreeFetchOptions({
        automation: {
          runContext: {
            kind: 'workspace-run',
            projectId: 'proj-1',
            hostId: 'ssh:prod-ssh',
            projectHostSetupId: 'setup-ssh',
            repoId: 'repo-twin',
            path: '/srv/app'
          },
          executionTargetType: 'ssh',
          executionTargetId: 'prod-ssh'
        },
        destination: makeDestination('ssh', 'prod-ssh')
      })
    ).toEqual({ executionHostId: 'ssh:prod-ssh' })
  })

  it('targets saved direct SSH host from runContext when destination is null', () => {
    expect(
      automationEditWorktreeFetchOptions({
        automation: {
          runContext: {
            kind: 'workspace-run',
            projectId: 'proj-1',
            hostId: 'ssh:prod-ssh',
            projectHostSetupId: 'setup-ssh',
            repoId: 'repo-twin',
            path: '/srv/app'
          },
          executionTargetType: 'ssh',
          executionTargetId: 'prod-ssh'
        },
        destination: null
      })
    ).toEqual({ executionHostId: 'ssh:prod-ssh' })
  })

  it('targets runtime host for paired server destinations', () => {
    expect(
      automationEditWorktreeFetchOptions({
        automation: {
          runContext: null,
          executionTargetType: 'local',
          executionTargetId: 'local'
        },
        destination: makeDestination('runtime', 'env-linux')
      })
    ).toEqual({ executionHostId: 'runtime:env-linux' })
  })

  it('explicitly targets local host so global focus never redirects local edits', () => {
    expect(
      automationEditWorktreeFetchOptions({
        automation: {
          runContext: null,
          executionTargetType: 'local',
          executionTargetId: 'local'
        },
        destination: makeDestination('local')
      })
    ).toEqual({ executionHostId: 'local' })
  })
})

describe('resolveAutomationWorkspaceStatus (canonical absence proof)', () => {
  const baseInput = {
    isEditing: true,
    isBot: false,
    workspaceMode: 'existing' as const,
    workspaceId: 'repo-twin::/srv/app/wt-deleted',
    projectId: 'repo-twin',
    targetHostId: 'ssh:prod-ssh' as const,
    projectInHostCatalog: true,
    worktrees: [],
    folderWorkspaces: []
  }

  it('does not claim deletion on a metadata-fallback listing (no authoritative Git proof)', () => {
    const catalogState = emptyCatalogState({
      sshConnectionStates: new Map([['prod-ssh', makeConnectedSsh('prod-ssh', 3)]]),
      detectedWorktreesByRepo: {
        'repo-twin': {
          repoId: 'repo-twin',
          worktrees: [],
          authoritative: false,
          source: 'metadata-fallback'
        }
      }
    })
    expect(
      resolveAutomationWorkspaceStatus({
        ...baseInput,
        refreshStatus: 'idle',
        catalogState
      })
    ).toBe('unknown')
  })

  it('invalidates absence proof after an SSH host-generation change', () => {
    const staleAuthority: WorktreeCatalogAuthority = {
      executionHostId: 'ssh:prod-ssh',
      directSshAuthority: {
        targetId: 'prod-ssh',
        providerEpoch: EPOCH_1,
        connectionGeneration: 3
      }
    }
    const catalogState = emptyCatalogState({
      sshConnectionStates: new Map([['prod-ssh', makeConnectedSsh('prod-ssh', 4)]]),
      detectedWorktreesByRepo: {
        'repo-twin': { repoId: 'repo-twin', worktrees: [], authoritative: true, source: 'git' }
      },
      worktreeCatalogAuthorityByRepoHost: {
        [worktreeCatalogVersionKey('repo-twin', 'ssh:prod-ssh')]: staleAuthority
      }
    })
    expect(
      resolveAutomationWorkspaceStatus({
        ...baseInput,
        refreshStatus: 'idle',
        catalogState
      })
    ).toBe('unknown')
  })

  it('does not claim deletion for a hidden workspace still present in detectedWorktreesByRepo', () => {
    const currentAuthority: WorktreeCatalogAuthority = {
      executionHostId: 'ssh:prod-ssh',
      directSshAuthority: {
        targetId: 'prod-ssh',
        providerEpoch: EPOCH_1,
        connectionGeneration: 3
      }
    }
    const catalogState = emptyCatalogState({
      sshConnectionStates: new Map([['prod-ssh', makeConnectedSsh('prod-ssh', 3)]]),
      worktreesByRepo: { 'repo-twin': [] },
      detectedWorktreesByRepo: {
        'repo-twin': {
          repoId: 'repo-twin',
          worktrees: [HIDDEN_WORKTREE],
          authoritative: true,
          source: 'git'
        }
      },
      worktreeCatalogAuthorityByRepoHost: {
        [worktreeCatalogVersionKey('repo-twin', 'ssh:prod-ssh')]: currentAuthority
      }
    })
    expect(
      resolveAutomationWorkspaceStatus({
        ...baseInput,
        workspaceId: HIDDEN_WORKTREE.id,
        refreshStatus: 'idle',
        catalogState
      })
    ).toBe('unknown')
  })

  it('confirms absence on an authoritative empty Git listing for the selected host', () => {
    const currentAuthority: WorktreeCatalogAuthority = {
      executionHostId: 'ssh:prod-ssh',
      directSshAuthority: {
        targetId: 'prod-ssh',
        providerEpoch: EPOCH_1,
        connectionGeneration: 3
      }
    }
    const catalogState = emptyCatalogState({
      sshConnectionStates: new Map([['prod-ssh', makeConnectedSsh('prod-ssh', 3)]]),
      worktreesByRepo: { 'repo-twin': [] },
      detectedWorktreesByRepo: {
        'repo-twin': { repoId: 'repo-twin', worktrees: [], authoritative: true, source: 'git' }
      },
      worktreeCatalogAuthorityByRepoHost: {
        [worktreeCatalogVersionKey('repo-twin', 'ssh:prod-ssh')]: currentAuthority
      }
    })
    expect(
      resolveAutomationWorkspaceStatus({
        ...baseInput,
        refreshStatus: 'idle',
        catalogState
      })
    ).toBe('confirmed-absent')
  })

  it('reports loading while refresh is in flight and error after a failed refresh', () => {
    expect(
      resolveAutomationWorkspaceStatus({
        ...baseInput,
        refreshStatus: 'loading',
        catalogState: emptyCatalogState()
      })
    ).toBe('loading')
    expect(
      resolveAutomationWorkspaceStatus({
        ...baseInput,
        refreshStatus: 'error',
        catalogState: emptyCatalogState()
      })
    ).toBe('error')
  })

  it('returns unknown (never host error) when editing an automation whose project is absent', () => {
    expect(
      resolveAutomationWorkspaceStatus({
        ...baseInput,
        projectInHostCatalog: false,
        refreshStatus: 'error',
        catalogState: emptyCatalogState()
      })
    ).toBe('unknown')
  })

  it('uses canonical host-qualified absence proof for folder workspaces across generation changes', () => {
    const envId = 'env-folder-edit'
    const hostId = `runtime:${envId}` as const
    const target = { kind: 'environment' as const, environmentId: envId }
    const storeGetter = () => ({ removedRuntimeEnvironmentIds: new Set<string>() })
    const fence = claimHostCatalogFence(storeGetter, 'folder-workspaces', target)
    const appliedCatalog = withHostCatalogIdentity({}, hostId, fence)

    const presentFolder = makeFolderWorkspace('fw-1', hostId)
    expect(
      resolveAutomationWorkspaceStatus({
        ...baseInput,
        workspaceId: 'folder:fw-1',
        targetHostId: hostId,
        folderWorkspaces: [presentFolder],
        refreshStatus: 'idle',
        catalogState: emptyCatalogState({
          folderWorkspaces: [presentFolder],
          folderWorkspaceCatalogByHost: appliedCatalog
        })
      })
    ).toBe('present')

    expect(
      resolveAutomationWorkspaceStatus({
        ...baseInput,
        workspaceId: 'folder:fw-deleted',
        targetHostId: hostId,
        folderWorkspaces: [],
        refreshStatus: 'idle',
        catalogState: emptyCatalogState({
          folderWorkspaces: [],
          folderWorkspaceCatalogByHost: appliedCatalog
        })
      })
    ).toBe('confirmed-absent')

    // After a reconnect advances the runtime connection generation, the stale catalog cannot prove absence.
    advanceRuntimeEnvironmentConnectionGeneration(envId)
    expect(
      resolveAutomationWorkspaceStatus({
        ...baseInput,
        workspaceId: 'folder:fw-deleted',
        targetHostId: hostId,
        folderWorkspaces: [],
        refreshStatus: 'idle',
        catalogState: emptyCatalogState({
          folderWorkspaces: [],
          folderWorkspaceCatalogByHost: appliedCatalog
        })
      })
    ).toBe('unknown')
  })
})

describe('resolveAutomationTargetAbsenceStatus (shared list and detail status)', () => {
  const missingWorkspaceAvailability = {
    canRunNow: false as const,
    reason: 'missing-workspace' as const,
    message: 'The target workspace is no longer available.'
  }
  const missingProjectAvailability = {
    canRunNow: false as const,
    reason: 'missing-project' as const,
    message: 'The target project is no longer available.'
  }

  it('returns failed for both list and detail when the authority refresh failed', () => {
    const status = resolveAutomationTargetAbsenceStatus({
      automation: {
        workspaceId: null,
        runContext: {
          kind: 'workspace-run',
          projectId: 'p1',
          hostId: 'runtime:env-1',
          projectHostSetupId: 's1',
          repoId: 'r1',
          path: '/app'
        },
        executionTargetType: 'local',
        executionTargetId: 'local'
      },
      availability: missingProjectAvailability,
      repo: null,
      context: {
        catalogState: emptyCatalogState(),
        failedAuthorityKeys: new Set([
          automationAuthorityCatalogKey({ kind: 'runtime', environmentId: 'env-1' })
        ]),
        startupWorktreeRefreshCompleted: true
      }
    })
    expect(status).toEqual({ kind: 'failed' })
  })

  it('returns disconnected instead of loading when an SSH host is disconnected', () => {
    const status = resolveAutomationTargetAbsenceStatus({
      automation: {
        workspaceId: 'repo-twin::/srv/app/wt-1',
        runContext: null,
        executionTargetType: 'ssh',
        executionTargetId: 'prod-ssh'
      },
      availability: missingWorkspaceAvailability,
      repo: SSH_REPO,
      context: {
        catalogState: emptyCatalogState({
          sshConnectionStates: new Map([
            [
              'prod-ssh',
              { targetId: 'prod-ssh', status: 'disconnected', error: null, reconnectAttempt: 0 }
            ]
          ])
        }),
        startupWorktreeRefreshCompleted: true
      }
    })
    expect(status).toEqual({ kind: 'disconnected' })
  })

  it('returns unknown (not confirmed-absent or loading) for an unhydrated repo catalog when idle', () => {
    const status = resolveAutomationTargetAbsenceStatus({
      automation: {
        workspaceId: null,
        runContext: null,
        executionTargetType: 'local',
        executionTargetId: 'local'
      },
      availability: missingProjectAvailability,
      repo: null,
      context: {
        catalogState: emptyCatalogState({ repoCatalogByHost: {} }),
        startupWorktreeRefreshCompleted: true,
        isLoadingList: false
      }
    })
    expect(status).toEqual({ kind: 'unknown' })
  })

  it('confirms missing-project once the host repo catalog is hydrated', () => {
    const status = resolveAutomationTargetAbsenceStatus({
      automation: {
        workspaceId: null,
        runContext: null,
        executionTargetType: 'local',
        executionTargetId: 'local'
      },
      availability: missingProjectAvailability,
      repo: null,
      context: {
        catalogState: emptyCatalogState({
          repoCatalogByHost: { local: LOCAL_CATALOG_IDENTITY }
        }),
        startupWorktreeRefreshCompleted: true
      }
    })
    expect(status).toEqual({ kind: 'confirmed-absent', target: 'project' })
  })

  it('confirms missing-workspace on a successful authoritative empty Git listing', () => {
    const status = resolveAutomationTargetAbsenceStatus({
      automation: {
        workspaceId: 'repo-twin::/local/app/wt-deleted',
        runContext: null,
        executionTargetType: 'local',
        executionTargetId: 'local'
      },
      availability: missingWorkspaceAvailability,
      repo: LOCAL_REPO,
      context: {
        catalogState: emptyCatalogState({
          worktreesByRepo: { 'repo-twin': [] },
          detectedWorktreesByRepo: {
            'repo-twin': { repoId: 'repo-twin', worktrees: [], authoritative: true, source: 'git' }
          },
          worktreeCatalogAuthorityByRepoHost: {
            [worktreeCatalogVersionKey('repo-twin', 'local')]: { executionHostId: 'local' }
          }
        }),
        startupWorktreeRefreshCompleted: true
      }
    })
    expect(status).toEqual({ kind: 'confirmed-absent', target: 'workspace' })
  })

  it('returns unknown (never loading) when a runtime status entry is missing and no request is in flight', () => {
    const status = resolveAutomationTargetAbsenceStatus({
      automation: {
        workspaceId: null,
        runContext: {
          kind: 'workspace-run',
          projectId: 'p1',
          hostId: 'runtime:env-missing-status',
          projectHostSetupId: 's1',
          repoId: 'r1',
          path: '/app'
        },
        executionTargetType: 'local',
        executionTargetId: 'local'
      },
      availability: missingProjectAvailability,
      repo: null,
      context: {
        catalogState: emptyCatalogState(),
        runtimeStatusByEnvironmentId: new Map(),
        startupWorktreeRefreshCompleted: true,
        isLoadingList: false
      }
    })
    expect(status).toEqual({ kind: 'unknown' })
  })

  it('invalidates runtime repo and folder absence proof after a reconnect generation change', () => {
    const envId = 'env-reconnect-proof'
    const hostId = `runtime:${envId}` as const
    const target = { kind: 'environment' as const, environmentId: envId }
    const storeGetter = () => ({ removedRuntimeEnvironmentIds: new Set<string>() })
    const repoFence = claimHostCatalogFence(storeGetter, 'repos', target)
    const folderFence = claimHostCatalogFence(storeGetter, 'folder-workspaces', target)
    const repoCatalogByHost = withHostCatalogIdentity({}, hostId, repoFence)
    const folderWorkspaceCatalogByHost = withHostCatalogIdentity({}, hostId, folderFence)
    const runtimeStatusByEnvironmentId = new Map([[envId, makeReadyRuntimeStatus(envId)]])
    const runtimeAutomation = {
      workspaceId: 'folder:fw-gone',
      runContext: {
        kind: 'workspace-run' as const,
        projectId: 'p1',
        hostId,
        projectHostSetupId: 's1',
        repoId: 'r1',
        path: '/srv/app'
      },
      executionTargetType: 'local' as const,
      executionTargetId: 'local'
    }

    expect(
      resolveAutomationTargetAbsenceStatus({
        automation: runtimeAutomation,
        availability: missingProjectAvailability,
        repo: null,
        context: {
          catalogState: emptyCatalogState({ repoCatalogByHost }),
          runtimeStatusByEnvironmentId,
          startupWorktreeRefreshCompleted: true
        }
      })
    ).toEqual({ kind: 'confirmed-absent', target: 'project' })

    expect(
      resolveAutomationTargetAbsenceStatus({
        automation: runtimeAutomation,
        availability: missingWorkspaceAvailability,
        repo: null,
        context: {
          catalogState: emptyCatalogState({ folderWorkspaceCatalogByHost }),
          runtimeStatusByEnvironmentId,
          startupWorktreeRefreshCompleted: true
        }
      })
    ).toEqual({ kind: 'confirmed-absent', target: 'workspace' })

    // Reconnect bumps connection generation: stale catalogs must yield unknown, not confirmed-absent.
    advanceRuntimeEnvironmentConnectionGeneration(envId)

    expect(
      resolveAutomationTargetAbsenceStatus({
        automation: runtimeAutomation,
        availability: missingProjectAvailability,
        repo: null,
        context: {
          catalogState: emptyCatalogState({ repoCatalogByHost }),
          runtimeStatusByEnvironmentId,
          startupWorktreeRefreshCompleted: true
        }
      })
    ).toEqual({ kind: 'unknown' })

    expect(
      resolveAutomationTargetAbsenceStatus({
        automation: runtimeAutomation,
        availability: missingWorkspaceAvailability,
        repo: null,
        context: {
          catalogState: emptyCatalogState({ folderWorkspaceCatalogByHost }),
          runtimeStatusByEnvironmentId,
          startupWorktreeRefreshCompleted: true
        }
      })
    ).toEqual({ kind: 'unknown' })
  })

  it('does not claim missing-workspace for a hidden worktree still present in detectedWorktreesByRepo', () => {
    const currentAuthority: WorktreeCatalogAuthority = {
      executionHostId: 'ssh:prod-ssh',
      directSshAuthority: {
        targetId: 'prod-ssh',
        providerEpoch: EPOCH_1,
        connectionGeneration: 3
      }
    }
    const status = resolveAutomationTargetAbsenceStatus({
      automation: {
        workspaceId: HIDDEN_WORKTREE.id,
        runContext: null,
        executionTargetType: 'ssh',
        executionTargetId: 'prod-ssh'
      },
      availability: missingWorkspaceAvailability,
      repo: SSH_REPO,
      context: {
        catalogState: emptyCatalogState({
          sshConnectionStates: new Map([['prod-ssh', makeConnectedSsh('prod-ssh', 3)]]),
          worktreesByRepo: { 'repo-twin': [] },
          detectedWorktreesByRepo: {
            'repo-twin': {
              repoId: 'repo-twin',
              worktrees: [HIDDEN_WORKTREE],
              authoritative: true,
              source: 'git'
            }
          },
          worktreeCatalogAuthorityByRepoHost: {
            [worktreeCatalogVersionKey('repo-twin', 'ssh:prod-ssh')]: currentAuthority
          }
        }),
        startupWorktreeRefreshCompleted: true
      }
    })
    expect(status).toEqual({ kind: 'unknown' })
  })
})
