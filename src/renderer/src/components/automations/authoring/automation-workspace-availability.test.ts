import { describe, expect, it } from 'vitest'
import type {
  SshConnectionState,
  SshProviderEpoch
} from '../../../../../shared/remote-runtime/ssh/ssh-types'
import { worktreeCatalogVersionKey } from '@/store/slices/worktrees/listing/worktree-catalog-version-state'
import type { WorktreeCatalogAuthority } from '@/store/slices/worktrees/listing/worktree-slice-types'
import type { AutomationCreateDestination } from './automation-create-destination'
import {
  automationEditWorktreeFetchOptions,
  resolveAutomationWorkspaceStatus,
  resolveConfirmedMissingAutomationTarget,
  type WorktreeCatalogConfirmationState
} from './automation-workspace-availability'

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

function emptyCatalogState(
  overrides: Partial<WorktreeCatalogConfirmationState> = {}
): WorktreeCatalogConfirmationState {
  return {
    worktreeCatalogAuthorityByRepoHost: {},
    sshConnectionStates: new Map(),
    runtimeEnvironments: [],
    ...overrides
  }
}

describe('automationEditWorktreeFetchOptions (P2 host-qualified edit refresh)', () => {
  it('targets direct SSH host even when a local twin shares the same projectId', () => {
    const sshDestination = makeDestination('ssh', 'prod-ssh')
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
        destination: sshDestination
      })
    ).toEqual({ executionHostId: 'ssh:prod-ssh' })
  })

  it('targets saved direct SSH host from runContext when destination is null (disconnected/orphan)', () => {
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

describe('resolveAutomationWorkspaceStatus (P3 confirmed host absence)', () => {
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

  it('stays loading while refresh is in flight or unconfirmed even when a local twin is loaded', () => {
    const localTwinLoaded: WorktreeCatalogAuthority = {
      executionHostId: 'local'
    }
    const catalogState = emptyCatalogState({
      worktreeCatalogAuthorityByRepoHost: {
        [worktreeCatalogVersionKey('repo-twin', 'local')]: localTwinLoaded
      }
    })
    expect(
      resolveAutomationWorkspaceStatus({
        ...baseInput,
        refreshStatus: 'loading',
        catalogState
      })
    ).toBe('loading')
    expect(
      resolveAutomationWorkspaceStatus({
        ...baseInput,
        refreshStatus: 'idle',
        catalogState
      })
    ).toBe('loading')
  })

  it('returns error after a failed refresh with no deleted claim', () => {
    expect(
      resolveAutomationWorkspaceStatus({
        ...baseInput,
        refreshStatus: 'error',
        catalogState: emptyCatalogState()
      })
    ).toBe('error')
  })

  it('returns confirmed-absent when the selected host listing succeeded with other worktrees', () => {
    expect(
      resolveAutomationWorkspaceStatus({
        ...baseInput,
        worktrees: [{ id: 'repo-twin::/srv/app/main' }],
        refreshStatus: 'loaded',
        catalogState: emptyCatalogState()
      })
    ).toBe('confirmed-absent')
  })

  it('keeps a successful empty listing confirmed-absent', () => {
    const localEmptyAuthority: WorktreeCatalogAuthority = {
      executionHostId: 'local'
    }
    expect(
      resolveAutomationWorkspaceStatus({
        ...baseInput,
        targetHostId: 'local',
        worktrees: [],
        refreshStatus: 'idle',
        catalogState: emptyCatalogState({
          worktreeCatalogAuthorityByRepoHost: {
            [worktreeCatalogVersionKey('repo-twin', 'local')]: localEmptyAuthority
          }
        })
      })
    ).toBe('confirmed-absent')
  })
})

describe('resolveConfirmedMissingAutomationTarget (list/detail confirmation)', () => {
  const sshRepo = {
    id: 'repo-twin',
    path: '/srv/app',
    displayName: 'app',
    badgeColor: '',
    addedAt: 1,
    connectionId: 'prod-ssh',
    executionHostId: 'ssh:prod-ssh' as const
  }

  it('suppresses missing-workspace badge when only local twin is loaded and SSH listing is unconfirmed', () => {
    const result = resolveConfirmedMissingAutomationTarget({
      automation: {
        workspaceId: 'repo-twin::/srv/app/wt-1',
        runContext: null,
        executionTargetType: 'ssh',
        executionTargetId: 'prod-ssh'
      },
      availability: {
        canRunNow: false,
        reason: 'missing-workspace',
        message: 'The target workspace is no longer available.'
      },
      repo: sshRepo,
      catalogState: emptyCatalogState({
        worktreeCatalogAuthorityByRepoHost: {
          [worktreeCatalogVersionKey('repo-twin', 'local')]: { executionHostId: 'local' }
        }
      })
    })
    expect(result).toBeNull()
  })

  it('confirms missing-workspace when the SSH host has a current authoritative listing', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: branded SshProviderEpoch value for test fixture.
    const providerEpoch = 'epoch-1' as SshProviderEpoch
    const connected: SshConnectionState = {
      targetId: 'prod-ssh',
      status: 'connected',
      error: null,
      reconnectAttempt: 0,
      providerEpoch,
      connectionGeneration: 3
    }
    const result = resolveConfirmedMissingAutomationTarget({
      automation: {
        workspaceId: 'repo-twin::/srv/app/wt-1',
        runContext: null,
        executionTargetType: 'ssh',
        executionTargetId: 'prod-ssh'
      },
      availability: {
        canRunNow: false,
        reason: 'missing-workspace',
        message: 'The target workspace is no longer available.'
      },
      repo: sshRepo,
      catalogState: emptyCatalogState({
        sshConnectionStates: new Map([['prod-ssh', connected]]),
        worktreeCatalogAuthorityByRepoHost: {
          [worktreeCatalogVersionKey('repo-twin', 'ssh:prod-ssh')]: {
            executionHostId: 'ssh:prod-ssh',
            directSshAuthority: {
              targetId: 'prod-ssh',
              providerEpoch,
              connectionGeneration: 3
            }
          }
        }
      })
    })
    expect(result).toBe('workspace')
  })

  it('suppresses missing-project when the runtime host listing failed or is not ready', () => {
    const failedResult = resolveConfirmedMissingAutomationTarget({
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
      availability: {
        canRunNow: false,
        reason: 'missing-project',
        message: 'The target project is no longer available.'
      },
      repo: null,
      catalogState: emptyCatalogState(),
      failedAuthorityKeys: new Set(['runtime:env-1'])
    })
    expect(failedResult).toBeNull()
  })
})
