import { describe, expect, it } from 'vitest'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type {
  SshConnectionState,
  SshProviderEpoch
} from '../../../../../shared/remote-runtime/ssh/ssh-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { DetectedWorktree } from '../../../../../shared/worktree/types'
import {
  claimHostCatalogFence,
  withHostCatalogIdentity
} from '@/store/host-catalog/host-catalog-fence'
import { advanceRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { worktreeCatalogVersionKey } from '@/store/slices/worktrees/listing/worktree-catalog-version-state'
import type { WorktreeCatalogAuthority } from '@/store/slices/worktrees/listing/worktree-slice-types'
import type { AutomationCreateDestination } from './automation-create-destination'
import {
  automationEditWorktreeFetchOptions,
  resolveAutomationEditWorktreeRefreshPlan,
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

  it('targets paired runtime host when authority is runtime even if runContext.hostId is local', () => {
    expect(
      automationEditWorktreeFetchOptions({
        automation: {
          runContext: {
            kind: 'workspace-run',
            projectId: 'proj-1',
            hostId: 'local',
            projectHostSetupId: 'setup-1',
            repoId: 'repo-twin',
            path: '/srv/app'
          },
          executionTargetType: 'local',
          executionTargetId: 'local'
        },
        destination: null,
        authority: { kind: 'runtime', environmentId: 'env-linux' }
      })
    ).toEqual({ executionHostId: 'runtime:env-linux' })
  })
})

describe('resolveAutomationEditWorktreeRefreshPlan (uses getAutomationRunRepoId to match draft)', () => {
  it('uses runContext.repoId when persisted projectId differs from repoId', () => {
    expect(
      resolveAutomationEditWorktreeRefreshPlan({
        automation: {
          bot: undefined,
          projectId: 'github:org/app',
          workspaceId: 'repo-twin::/local/app/wt-1',
          runContext: {
            kind: 'workspace-run',
            projectId: 'github:org/app',
            hostId: 'local',
            projectHostSetupId: 'setup-local',
            repoId: 'repo-twin',
            path: '/local/app'
          },
          executionTargetType: 'local',
          executionTargetId: 'local'
        },
        destination: makeDestination('local'),
        repos: [LOCAL_REPO]
      })
    ).toEqual({
      repoId: 'repo-twin',
      fetchOptions: { executionHostId: 'local' },
      refreshKey: 'repo-twin|local'
    })
  })

  it('matches legacy projectId when runContext is absent and skips absent repos', () => {
    expect(
      resolveAutomationEditWorktreeRefreshPlan({
        automation: {
          bot: undefined,
          projectId: 'repo-twin',
          workspaceId: 'repo-twin::/local/app/wt-1',
          runContext: null,
          executionTargetType: 'local',
          executionTargetId: 'local'
        },
        destination: makeDestination('local'),
        repos: [LOCAL_REPO]
      })
    ).toEqual({
      repoId: 'repo-twin',
      fetchOptions: { executionHostId: 'local' },
      refreshKey: 'repo-twin|local'
    })

    expect(
      resolveAutomationEditWorktreeRefreshPlan({
        automation: {
          bot: undefined,
          projectId: 'repo-missing',
          workspaceId: 'repo-missing::/local/missing/wt-1',
          runContext: null,
          executionTargetType: 'local',
          executionTargetId: 'local'
        },
        destination: makeDestination('local'),
        repos: [LOCAL_REPO]
      })
    ).toBeNull()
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
