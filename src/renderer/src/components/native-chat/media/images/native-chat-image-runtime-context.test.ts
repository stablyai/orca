import { expect, it } from 'vitest'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  createWorktreeImageRuntimeContextSelector,
  type WorktreeImageRouteState
} from './native-chat-image-runtime-context'

const resolveContext = (state: WorktreeImageRouteState, worktreeId: string) =>
  createWorktreeImageRuntimeContextSelector(worktreeId)(state)

function makeFolderWorkspace(
  overrides: Partial<FolderWorkspace> & Pick<FolderWorkspace, 'id' | 'folderPath'>
): FolderWorkspace {
  return {
    projectGroupId: 'group-1',
    name: overrides.id,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function baseState(overrides: Partial<WorktreeImageRouteState> = {}): WorktreeImageRouteState {
  return {
    repos: [],
    settings: null,
    worktreesByRepo: {},
    detectedWorktreesByRepo: {},
    folderWorkspaces: [],
    projectGroups: [],
    restoredRuntimeHostIdByWorkspaceSessionKey: {},
    activeWorktreeId: null,
    activeWorkspaceExecutionHostId: null,
    runtimeEnvironments: [],
    runtimeEnvironmentCatalogHydrated: true,
    removedRuntimeEnvironmentIds: new Set(),
    wslMovedProjects: [],
    floatingWorkspacePath: null,
    sshConnectionStates: new Map(),
    sshStateByEnvironment: new Map(),
    ...overrides
  }
}

it('routes remote runtime worktree and folder image reads to the owning environment with pairing revision, and fails closed on direct-SSH, unhydrated, and ambiguous twin workspaces', () => {
  const remoteState = baseState({
    runtimeEnvironments: [publicRuntimeEnvironment({ id: 'env-remote', pairingRevision: 7 })],
    // Seed a connected direct-SSH session so only the direct-SSH route guard can reject it.
    sshConnectionStates: new Map([
      [
        'ssh-direct',
        {
          targetId: 'ssh-direct',
          status: 'connected',
          error: null,
          reconnectAttempt: 0,
          connectionGeneration: 3
        }
      ]
    ]),
    repos: [
      {
        id: 'repo-remote',
        displayName: 'demo',
        path: '/remote/repo',
        badgeColor: '#000000',
        addedAt: 1,
        executionHostId: 'runtime:env-remote'
      },
      {
        id: 'repo-local',
        displayName: 'local',
        path: '/local/repo',
        badgeColor: '#000000',
        addedAt: 1
      },
      {
        id: 'repo-ssh',
        displayName: 'ssh',
        path: '/ssh/repo',
        badgeColor: '#000000',
        addedAt: 1,
        connectionId: 'ssh-direct'
      },
      {
        id: 'repo-twin',
        displayName: 'twin',
        path: '/shared/repo',
        badgeColor: '#000000',
        addedAt: 1
      },
      {
        id: 'repo-twin',
        displayName: 'twin',
        path: '/shared/repo',
        badgeColor: '#000000',
        addedAt: 1,
        executionHostId: 'runtime:env-remote'
      }
    ],
    worktreesByRepo: {
      'repo-remote': [
        makeWorktree({
          id: 'repo-remote::/remote/wt',
          repoId: 'repo-remote',
          path: '/remote/wt',
          hostId: 'runtime:env-remote',
          runtimeOwnerEnvironmentId: 'env-remote'
        })
      ],
      'repo-local': [
        makeWorktree({
          id: 'repo-local::/local/wt',
          repoId: 'repo-local',
          path: '/local/wt'
        })
      ],
      'repo-ssh': [
        makeWorktree({
          id: 'repo-ssh::/ssh/wt',
          repoId: 'repo-ssh',
          path: '/ssh/wt',
          hostId: 'ssh:ssh-direct'
        })
      ],
      'repo-twin': [
        makeWorktree({
          id: 'repo-twin::/shared/wt',
          repoId: 'repo-twin',
          path: '/shared/wt',
          hostId: 'local'
        }),
        makeWorktree({
          id: 'repo-twin::/shared/wt',
          repoId: 'repo-twin',
          path: '/shared/wt',
          hostId: 'runtime:env-remote',
          runtimeOwnerEnvironmentId: 'env-remote'
        })
      ]
    },
    folderWorkspaces: [
      makeFolderWorkspace({
        id: 'folder-remote',
        folderPath: '/remote/docs',
        executionHostId: 'runtime:env-remote'
      })
    ]
  })

  expect(resolveContext(remoteState, 'repo-remote::/remote/wt')).toEqual({
    target: { kind: 'environment', environmentId: 'env-remote' },
    worktreeId: 'repo-remote::/remote/wt',
    worktreePath: '/remote/wt',
    expectedExecutionHostId: 'local',
    expectedEnvironmentPairingRevision: 7
  })

  expect(resolveContext(remoteState, 'folder:folder-remote')).toEqual({
    target: { kind: 'environment', environmentId: 'env-remote' },
    worktreeId: 'folder:folder-remote',
    worktreePath: '/remote/docs',
    expectedExecutionHostId: 'local',
    expectedEnvironmentPairingRevision: 7
  })

  expect(resolveContext(remoteState, 'repo-local::/local/wt')).toEqual({
    target: { kind: 'local' },
    worktreeId: 'repo-local::/local/wt',
    worktreePath: '/local/wt',
    expectedExecutionHostId: 'local'
  })

  // Direct SSH without a serving runtime and inactive twin workspaces must fail closed.
  expect(resolveContext(remoteState, 'repo-ssh::/ssh/wt')).toBeNull()
  expect(resolveContext(remoteState, 'repo-twin::/shared/wt')).toBeNull()
  expect(
    resolveContext(
      {
        ...remoteState,
        activeWorktreeId: 'repo-twin::/shared/wt',
        activeWorkspaceExecutionHostId: 'runtime:env-remote'
      },
      'repo-twin::/shared/wt'
    )
  ).toEqual({
    target: { kind: 'environment', environmentId: 'env-remote' },
    worktreeId: 'repo-twin::/shared/wt',
    worktreePath: '/shared/wt',
    expectedExecutionHostId: 'local',
    expectedEnvironmentPairingRevision: 7
  })

  // An unstamped detected worktree without a repo row waits for runtime catalog hydration before resolving locally.
  const detectedState = baseState({
    runtimeEnvironments: [publicRuntimeEnvironment({ id: 'env-remote', pairingRevision: 7 })],
    detectedWorktreesByRepo: {
      'repo-detected': {
        repoId: 'repo-detected',
        authoritative: true,
        source: 'git',
        worktrees: [
          {
            ...makeWorktree({
              id: 'repo-detected::/local/detected',
              repoId: 'repo-detected',
              path: '/local/detected'
            }),
            ownership: 'external',
            selectedCheckout: false,
            visible: true
          }
        ]
      }
    }
  })
  expect(
    resolveContext(
      { ...detectedState, runtimeEnvironmentCatalogHydrated: false },
      'repo-detected::/local/detected'
    )
  ).toBeNull()
  expect(
    resolveContext(
      { ...detectedState, runtimeEnvironmentCatalogHydrated: true },
      'repo-detected::/local/detected'
    )
  ).toEqual({
    target: { kind: 'local' },
    worktreeId: 'repo-detected::/local/detected',
    worktreePath: '/local/detected',
    expectedExecutionHostId: 'local'
  })
})

it('preserves context identity across unrelated store updates and updates when pairing revision changes', () => {
  const select = createWorktreeImageRuntimeContextSelector('repo-remote::/remote/wt')
  const state1 = baseState({
    runtimeEnvironments: [publicRuntimeEnvironment({ id: 'env-remote', pairingRevision: 7 })],
    repos: [
      {
        id: 'repo-remote',
        displayName: 'demo',
        path: '/remote/repo',
        badgeColor: '#000000',
        addedAt: 1,
        executionHostId: 'runtime:env-remote'
      }
    ],
    worktreesByRepo: {
      'repo-remote': [
        makeWorktree({
          id: 'repo-remote::/remote/wt',
          repoId: 'repo-remote',
          path: '/remote/wt',
          hostId: 'runtime:env-remote',
          runtimeOwnerEnvironmentId: 'env-remote'
        })
      ]
    }
  })

  const first = select(state1)
  const second = select({ ...state1, activeWorktreeId: 'other-worktree' })
  expect(second).toBe(first)

  const repaired = select({
    ...state1,
    runtimeEnvironments: [publicRuntimeEnvironment({ id: 'env-remote', pairingRevision: 8 })]
  })
  expect(repaired).not.toBe(first)
  expect(repaired?.expectedEnvironmentPairingRevision).toBe(8)
})
