import { describe, expect, it } from 'vitest'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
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
import type { WorktreeCatalogAuthority } from '@/store/slices/worktrees/listing/worktree-slice-types'
import { automationAuthorityCatalogKey } from '../hosts/automation-host-catalog-types'
import {
  resolveAutomationTargetAbsenceStatus,
  type WorktreeCatalogConfirmationState
} from './automation-workspace-availability'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: branded SshProviderEpoch value for test fixtures.
const EPOCH_1 = 'epoch-1' as SshProviderEpoch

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
  const status: RuntimeStatus = {
    runtimeId: environmentId,
    rendererGraphEpoch: 1,
    graphStatus: 'ready',
    authoritativeWindowId: 1,
    liveTabCount: 0,
    liveLeafCount: 0
  }
  return {
    checkedAt: 1,
    status,
    snapshot: {
      environmentId,
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 1,
      status,
      verification: 'verified',
      transport: 'ready'
    }
  }
}

function makeOfflineRuntimeStatus(environmentId: string): RuntimeEnvironmentStatus {
  return {
    checkedAt: 1,
    status: null,
    snapshot: {
      environmentId,
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 1,
      status: null,
      verification: 'unavailable',
      transport: 'disconnected'
    }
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

  it('never reads the desktop local catalog for a paired-runtime row with a host-local ID', () => {
    const envId = 'env-paired-local-id'
    const hostId = `runtime:${envId}` as const
    const authority = { kind: 'runtime' as const, environmentId: envId }
    const runtimeLocalAutomation = {
      workspaceId: 'folder:fw-missing',
      runContext: {
        kind: 'workspace-run' as const,
        projectId: 'p1',
        hostId: 'local' as const,
        projectHostSetupId: 's1',
        repoId: 'r1',
        path: '/srv/app'
      },
      executionTargetType: 'local' as const,
      executionTargetId: 'local'
    }
    // Valid desktop catalog stamps must never prove absence for a paired-runtime row.
    const desktopStampedCatalog = emptyCatalogState({
      repoCatalogByHost: { local: LOCAL_CATALOG_IDENTITY },
      folderWorkspaceCatalogByHost: { local: LOCAL_CATALOG_IDENTITY }
    })

    expect(
      resolveAutomationTargetAbsenceStatus({
        automation: runtimeLocalAutomation,
        availability: missingProjectAvailability,
        repo: null,
        authority,
        context: {
          catalogState: desktopStampedCatalog,
          failedAuthorityKeys: new Set([automationAuthorityCatalogKey(authority)]),
          runtimeStatusByEnvironmentId: new Map([[envId, makeReadyRuntimeStatus(envId)]]),
          startupWorktreeRefreshCompleted: true
        }
      })
    ).toEqual({ kind: 'failed' })

    expect(
      resolveAutomationTargetAbsenceStatus({
        automation: runtimeLocalAutomation,
        availability: missingProjectAvailability,
        repo: null,
        authority,
        context: {
          catalogState: desktopStampedCatalog,
          runtimeStatusByEnvironmentId: new Map([[envId, makeOfflineRuntimeStatus(envId)]]),
          startupWorktreeRefreshCompleted: true
        }
      })
    ).toEqual({ kind: 'disconnected' })

    expect(
      resolveAutomationTargetAbsenceStatus({
        automation: runtimeLocalAutomation,
        availability: missingProjectAvailability,
        repo: null,
        authority,
        context: {
          catalogState: desktopStampedCatalog,
          runtimeStatusByEnvironmentId: new Map([[envId, makeReadyRuntimeStatus(envId)]]),
          startupWorktreeRefreshCompleted: true
        }
      })
    ).toEqual({ kind: 'unknown' })

    // Healthy control: paired runtime with its own current catalog stamp confirms absence.
    const storeGetter = () => ({ removedRuntimeEnvironmentIds: new Set<string>() })
    const runtimeFence = claimHostCatalogFence(storeGetter, 'repos', {
      kind: 'environment',
      environmentId: envId
    })
    expect(
      resolveAutomationTargetAbsenceStatus({
        automation: runtimeLocalAutomation,
        availability: missingProjectAvailability,
        repo: null,
        authority,
        context: {
          catalogState: emptyCatalogState({
            repoCatalogByHost: withHostCatalogIdentity(
              { local: LOCAL_CATALOG_IDENTITY },
              hostId,
              runtimeFence
            )
          }),
          runtimeStatusByEnvironmentId: new Map([[envId, makeReadyRuntimeStatus(envId)]]),
          startupWorktreeRefreshCompleted: true
        }
      })
    ).toEqual({ kind: 'confirmed-absent', target: 'project' })

    // Healthy control: desktop authority with the same local stamp confirms desktop absence.
    expect(
      resolveAutomationTargetAbsenceStatus({
        automation: runtimeLocalAutomation,
        availability: missingProjectAvailability,
        repo: null,
        authority: { kind: 'desktop' },
        context: {
          catalogState: desktopStampedCatalog,
          startupWorktreeRefreshCompleted: true
        }
      })
    ).toEqual({ kind: 'confirmed-absent', target: 'project' })
  })

  it('routes nested SSH on a paired runtime to the runtime authority and returns unknown when ready', () => {
    const envId = 'env-nested-ssh'
    const hostId = `runtime:${envId}` as const
    const authority = { kind: 'runtime' as const, environmentId: envId }
    const nestedSshAutomation = {
      workspaceId: 'repo-twin::/remote/app/wt-1',
      runContext: {
        kind: 'workspace-run' as const,
        projectId: 'p1',
        hostId: 'ssh:nested-box' as const,
        projectHostSetupId: 's1',
        repoId: 'repo-twin',
        path: '/remote/app'
      },
      executionTargetType: 'ssh' as const,
      executionTargetId: 'nested-box'
    }
    const storeGetter = () => ({ removedRuntimeEnvironmentIds: new Set<string>() })
    const runtimeFence = claimHostCatalogFence(storeGetter, 'repos', {
      kind: 'environment',
      environmentId: envId
    })
    const catalogWithRuntimeAndDesktop = emptyCatalogState({
      repoCatalogByHost: withHostCatalogIdentity(
        { local: LOCAL_CATALOG_IDENTITY },
        hostId,
        runtimeFence
      )
    })

    expect(
      resolveAutomationTargetAbsenceStatus({
        automation: nestedSshAutomation,
        availability: missingProjectAvailability,
        repo: null,
        authority,
        context: {
          catalogState: catalogWithRuntimeAndDesktop,
          failedAuthorityKeys: new Set([automationAuthorityCatalogKey(authority)]),
          runtimeStatusByEnvironmentId: new Map([[envId, makeReadyRuntimeStatus(envId)]]),
          startupWorktreeRefreshCompleted: true
        }
      })
    ).toEqual({ kind: 'failed' })

    expect(
      resolveAutomationTargetAbsenceStatus({
        automation: nestedSshAutomation,
        availability: missingProjectAvailability,
        repo: null,
        authority,
        context: {
          catalogState: catalogWithRuntimeAndDesktop,
          runtimeStatusByEnvironmentId: new Map([[envId, makeReadyRuntimeStatus(envId)]]),
          startupWorktreeRefreshCompleted: true
        }
      })
    ).toEqual({ kind: 'unknown' })
  })
})
