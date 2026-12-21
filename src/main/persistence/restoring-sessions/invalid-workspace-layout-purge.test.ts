import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  getDefaultPersistedState,
  getDefaultWorkspaceSession
} from '../../../shared/orca-profiles/constants'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/workspace/identity/floating-workspace-id'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  composeWorktreeHostIdentity,
  hostWorktreeTarget
} from '../../../shared/worktree/host-qualified-identity'
import type { DetectedWorktree, DetectedWorktreeListResult } from '../../../shared/worktree/types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { hasPendingSessionPatchDeltaFor } from '../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import { onOwnershipItemGone } from '../window-ownership-item-gone'
import type { ProfileStateAuthority } from '../loading-store/profile-writing/profile-state-authority'
import { Store } from '../loading-store/store'
import { dropWorkspacesTheListingInvalidates } from './invalid-workspace-layout-purge'
import { removeWorkspaceSessionOwner, removeWorkspaceSessionOwners } from './session-owner-removal'

function makeSession(keys: readonly string[]): WorkspaceSessionState {
  return {
    ...getDefaultPersistedState('/tmp').workspaceSession,
    tabsByWorktree: Object.fromEntries(keys.map((key) => [key, []])),
    unifiedTabs: {},
    openFilesByWorktree: {},
    browserTabsByWorktree: {}
  }
}

function makeDetectedWorktree(repoId: string, path: string): DetectedWorktree {
  return {
    id: `${repoId}::${path}`,
    repoId,
    path,
    head: 'abc123',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: false,
    displayName: path,
    comment: '',
    linkedIssue: null,
    linkedLinearIssue: null,
    linkedPR: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ownership: 'orca-managed',
    selectedCheckout: false,
    visible: true
  }
}

describe('dropWorkspacesTheListingInvalidates', () => {
  it('drops absent git worktrees only on authoritative scans while keeping other repos, folders, floating, and paired hosts', () => {
    const localKeys = [
      'repo-a::/wt/a1',
      'repo-a::/wt/a2',
      'repo-b::/wt/b1',
      'folder:/tmp/f1',
      FLOATING_TERMINAL_WORKTREE_ID
    ]
    const pairedKeys = ['repo-a::/wt/a2']
    const sessions = new Map<ExecutionHostId, WorkspaceSessionState>([
      [LOCAL_EXECUTION_HOST_ID, makeSession(localKeys)],
      ['runtime:peer-1', makeSession(pairedKeys)]
    ])
    const removed: { id: string; hostId: ExecutionHostId }[] = []
    const store = {
      getRepos: () => [
        { id: 'repo-a', kind: 'git' as const, path: '/repos/a' },
        { id: 'repo-b', kind: 'git' as const, path: '/repos/b' }
      ],
      getWorkspaceSession: (hostId?: string | null) =>
        sessions.get(normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID) ??
        makeSession([]),
      getWorkspaceSessionHostIds: () => [...sessions.keys()],
      getAllWorkspaceSessionPartitionIds: () => [...sessions.keys()],
      removeWorkspaceSessionStateForWorktrees: (
        targets: readonly { id: string; hostId: ExecutionHostId }[]
      ) => {
        for (const target of targets) {
          removed.push(target)
          const current = sessions.get(target.hostId)
          if (current) {
            const nextTabs = { ...current.tabsByWorktree }
            delete nextTabs[target.id]
            sessions.set(target.hostId, { ...current, tabsByWorktree: nextTabs })
          }
        }
      }
    }

    // Non-authoritative scan must never invalidate worktrees of a registered git repo.
    const nonAuthoritative: DetectedWorktreeListResult = {
      repoId: 'repo-a',
      repoKind: 'git',
      authoritative: false,
      source: 'metadata-fallback',
      catalogVersion: { epoch: '1', sequence: 1 },
      worktrees: []
    }
    dropWorkspacesTheListingInvalidates(store, nonAuthoritative)
    expect(removed).toEqual([])

    // Authoritative scan removes only the missing worktree of repo-a on local host.
    const authoritative: DetectedWorktreeListResult = {
      repoId: 'repo-a',
      repoKind: 'git',
      authoritative: true,
      source: 'git',
      catalogVersion: { epoch: '1', sequence: 2 },
      worktrees: [makeDetectedWorktree('repo-a', '/wt/a1')]
    }
    dropWorkspacesTheListingInvalidates(store, authoritative)
    expect(removed).toEqual([{ id: 'repo-a::/wt/a2', hostId: LOCAL_EXECUTION_HOST_ID }])

    // Re-running after removal sees the updated session without re-removing a2.
    dropWorkspacesTheListingInvalidates(store, {
      ...authoritative,
      catalogVersion: { epoch: '1', sequence: 3 }
    })
    expect(removed).toEqual([{ id: 'repo-a::/wt/a2', hostId: LOCAL_EXECUTION_HOST_ID }])
    expect(sessions.get('runtime:peer-1')?.tabsByWorktree['repo-a::/wt/a2']).toBeDefined()
  })
})

describe('batched session owner & worktree metadata removal invariants', () => {
  let tempDir = ''
  const openedStores: Store[] = []

  afterEach(async () => {
    const stores = openedStores.splice(0)
    await Promise.all(stores.map((store) => store.freezeWritesAsync()))
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true })
      tempDir = ''
    }
  })

  function createInMemoryStore(state: PersistedState): Store {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-batch-removal-'))
    installFakeAppEnvironment({ getPath: () => tempDir })
    const authority: ProfileStateAuthority = {
      readSerializedState: () => undefined,
      writeSerializedState: () => {}
    }
    const store = new Store({
      dataFile: join(tempDir, 'orca-state.json'),
      profileStateAuthority: authority,
      initialAuthorityState: { authority, takeParsedState: () => state },
      skipLayoutOwnerLoadRepairs: true
    })
    openedStores.push(store)
    return store
  }

  it('removeWorkspaceSessionOwners matches sequential removeWorkspaceSessionOwner across all fields', () => {
    const drop1 = 'repo-a::/wt/drop-1'
    const drop2 = 'repo-a::/wt/drop-2'
    const keep = 'repo-a::/wt/keep'
    const initial: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      activeWorktreeId: drop2,
      activeWorkspaceKey: `worktree:${drop2}`,
      activeTabId: 'tab-d1',
      tabsByWorktree: {
        [drop1]: [
          {
            id: 'tab-d1',
            ptyId: 'pty-d1',
            worktreeId: drop1,
            title: 'T1',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ],
        [drop2]: [
          {
            id: 'tab-d2',
            ptyId: 'pty-d2',
            worktreeId: drop2,
            title: 'T2',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 2
          }
        ],
        [keep]: [
          {
            id: 'tab-k',
            ptyId: 'pty-k',
            worktreeId: keep,
            title: 'TK',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 3
          }
        ]
      },
      terminalLayoutsByTabId: {
        'tab-d1': {
          root: { type: 'leaf', leafId: 'l1' },
          activeLeafId: 'l1',
          expandedLeafId: null
        },
        'tab-d2': {
          root: { type: 'leaf', leafId: 'l2' },
          activeLeafId: 'l2',
          expandedLeafId: null
        },
        'tab-k': { root: { type: 'leaf', leafId: 'lk' }, activeLeafId: 'lk', expandedLeafId: null }
      },
      terminalPtyIncarnationsByPaneKey: {
        'tab-d1:l1': 'inc-d1',
        'tab-d2:l2': 'inc-d2',
        'tab-k:lk': 'inc-k'
      },
      openFilesByWorktree: {
        [drop1]: [
          {
            filePath: '/shared.md',
            relativePath: 'shared.md',
            worktreeId: drop1,
            language: 'markdown'
          },
          {
            filePath: '/gone.md',
            relativePath: 'gone.md',
            worktreeId: drop1,
            language: 'markdown'
          }
        ],
        [drop2]: [
          {
            filePath: '/gone.md',
            relativePath: 'gone.md',
            worktreeId: drop2,
            language: 'markdown'
          }
        ],
        [keep]: [
          {
            filePath: '/shared.md',
            relativePath: 'shared.md',
            worktreeId: keep,
            language: 'markdown'
          }
        ]
      },
      markdownFrontmatterVisible: {
        '/shared.md': true,
        '/gone.md': true
      },
      lastVisitedAtByWorktreeId: {
        [drop1]: 10,
        [composeWorktreeHostIdentity(LOCAL_EXECUTION_HOST_ID, drop2)]: 20,
        [keep]: 30
      },
      activeWorktreeIdsOnShutdown: [drop1, keep, drop2],
      terminalTopologyRevisionByRepoId: { 'repo-a': 4, 'repo-b': 2 }
    }

    let sequential = initial
    for (const key of [drop1, drop2]) {
      sequential = removeWorkspaceSessionOwner(sequential, key, {
        advanceTerminalTopologyRevision: true
      })!
    }
    const batched = removeWorkspaceSessionOwners(initial, new Set([drop1, drop2]), {
      advanceTerminalTopologyRevision: true
    })!

    expect(batched).toEqual(sequential)
    expect(batched.markdownFrontmatterVisible).toEqual({ '/shared.md': true })
    expect(batched.terminalTopologyRevisionByRepoId).toEqual({ 'repo-a': 6, 'repo-b': 2 })
    expect(batched.activeWorktreeIdsOnShutdown).toEqual([keep])
  })

  it('removeWorkspaceSessionStateForWorktrees records a single patch delta and notifies ownership listeners for every target', () => {
    const state = getDefaultPersistedState('/tmp/orca-batch')
    state.repos = [
      {
        id: 'repo-a',
        path: '/repos/repo-a',
        displayName: 'Repo A',
        badgeColor: '#000000',
        addedAt: 1
      }
    ]
    const targets = Array.from({ length: 24 }, (_, i) =>
      hostWorktreeTarget({ id: `repo-a::/wt/stale-${i}`, hostId: LOCAL_EXECUTION_HOST_ID })
    )
    for (const target of targets) {
      state.workspaceSession.tabsByWorktree[target.id] = []
    }
    state.workspaceSession.tabsByWorktree['repo-a::/wt/keep'] = []

    const store = createInMemoryStore(state)
    const gone: string[] = []
    const unsub = onOwnershipItemGone((event) => {
      if (event.kind === 'workspace') {
        gone.push(event.workspaceKey)
      }
    })
    try {
      store.removeWorkspaceSessionStateForWorktrees(targets)
    } finally {
      unsub()
    }

    expect(gone).toEqual(targets.map((target) => target.id))
    const after = store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID)
    expect(Object.keys(after.tabsByWorktree)).toEqual(['repo-a::/wt/keep'])
    expect(hasPendingSessionPatchDeltaFor(after)).toBe(true)
  })

  it('removeWorktreeMetaBatch preserves sibling fencing rules and other-host identity rows', () => {
    const sshHost: ExecutionHostId = 'ssh:box-1'
    const state = getDefaultPersistedState('/tmp/orca-meta-batch')
    state.repos = [
      {
        id: 'repo-keep-sibling',
        path: '/remote/repo-keep-sibling',
        displayName: 'Keep Sibling',
        badgeColor: '#000000',
        addedAt: 1,
        connectionId: 'box-1',
        executionHostId: sshHost
      },
      {
        id: 'repo-empty-all',
        path: '/remote/repo-empty-all',
        displayName: 'Empty All',
        badgeColor: '#000000',
        addedAt: 1,
        connectionId: 'box-1',
        executionHostId: sshHost
      }
    ]
    const survivingSibling = 'repo-keep-sibling::/wt/surviving'
    const removedWithoutTabs = 'repo-keep-sibling::/wt/no-tabs'
    const removedEmptyAll1 = 'repo-empty-all::/wt/one'
    const removedEmptyAll2 = 'repo-empty-all::/wt/two'

    const metaRow = (displayName: string, hostId: ExecutionHostId): WorktreeMeta => ({
      displayName,
      hostId,
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0
    })

    state.worktreeMeta = {
      [survivingSibling]: metaRow('surviving', sshHost),
      [removedWithoutTabs]: metaRow('no-tabs', sshHost),
      [removedEmptyAll1]: metaRow('one', sshHost),
      [removedEmptyAll2]: metaRow('two', sshHost)
    }
    state.worktreeIdentityAliases = {
      [composeWorktreeHostIdentity(sshHost, removedWithoutTabs)]: ['id-ssh-1'],
      [composeWorktreeHostIdentity(LOCAL_EXECUTION_HOST_ID, removedWithoutTabs)]: ['id-local-1']
    }
    state.worktreeMetaByIdentity = {
      'id-ssh-1': metaRow('no-tabs', sshHost),
      'id-local-1': metaRow('local-copy', LOCAL_EXECUTION_HOST_ID)
    }
    state.workspaceSessionsByHostId = {
      [sshHost]: {
        ...getDefaultWorkspaceSession(),
        tabsByWorktree: {
          [survivingSibling]: [
            {
              id: 'tab-surviving',
              ptyId: null,
              worktreeId: survivingSibling,
              title: 'Surviving',
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: 1
            }
          ]
        },
        terminalTopologyRevisionByRepoId: {
          'repo-keep-sibling': 3,
          'repo-empty-all': 5
        }
      }
    }

    const store = createInMemoryStore(state)
    store.removeWorktreeMetaBatch([
      hostWorktreeTarget({ id: removedWithoutTabs, hostId: sshHost }),
      hostWorktreeTarget({ id: removedEmptyAll1, hostId: sshHost }),
      hostWorktreeTarget({ id: removedEmptyAll2, hostId: sshHost })
    ])

    const sshAfter = store.getWorkspaceSession(sshHost)
    // Surviving sibling has tabs and removedWithoutTabs had none: repo-keep-sibling must NOT be fenced.
    expect(sshAfter.terminalTopologyRevisionByRepoId?.['repo-keep-sibling']).toBe(3)
    // repo-empty-all has no surviving tabs on its owner partition: must be fenced.
    expect((sshAfter.terminalTopologyRevisionByRepoId?.['repo-empty-all'] ?? 0) > 5).toBe(true)
    expect(store.getWorktreeMeta(survivingSibling)).toBeDefined()
    expect(store.getWorktreeMeta(removedWithoutTabs)).toBeUndefined()
    expect(store.getWorktreeMeta(removedEmptyAll1)).toBeUndefined()
    expect(store.getWorktreeMeta(removedEmptyAll2)).toBeUndefined()
    // Other host's identity row for the same raw worktreeId survives.
    expect(
      store.peekWorktreeMetaForHost(removedWithoutTabs, LOCAL_EXECUTION_HOST_ID)
    ).toMatchObject({
      displayName: 'local-copy',
      hostId: LOCAL_EXECUTION_HOST_ID
    })
  })

  it('removeWorktreeMetaBatch resolves distinct owners before deletion and notifies ownership once per pair after cleanup', () => {
    const sshHost: ExecutionHostId = 'ssh:box-2'
    const state = getDefaultPersistedState('/tmp/orca-meta-gone')
    const localNoTabs = 'repo-a::/wt/no-tabs'
    const sharedPathId = 'repo-a::/wt/shared-path'
    const sshNoPartition = 'repo-b::/wt/ssh-only'
    const unhostedId = 'repo-c::/wt/unhosted'

    const metaRow = (
      displayName: string,
      hostId?: ExecutionHostId,
      instanceId?: string
    ): WorktreeMeta => ({
      displayName,
      ...(hostId ? { hostId } : {}),
      ...(instanceId ? { instanceId } : {}),
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0
    })

    state.worktreeMeta = {
      [localNoTabs]: metaRow('local-no-tabs', LOCAL_EXECUTION_HOST_ID, 'inst-local-no-tabs'),
      [sharedPathId]: metaRow('local-keeper', LOCAL_EXECUTION_HOST_ID, 'inst-local-keeper'),
      [unhostedId]: metaRow('unhosted', undefined, 'inst-unhosted')
    }
    state.worktreeIdentityAliases = {
      [composeWorktreeHostIdentity(LOCAL_EXECUTION_HOST_ID, localNoTabs)]: ['id-local-no-tabs'],
      [composeWorktreeHostIdentity(LOCAL_EXECUTION_HOST_ID, sharedPathId)]: ['id-local-keeper'],
      [composeWorktreeHostIdentity(sshHost, sharedPathId)]: ['id-ssh-shared']
    }
    state.worktreeMetaByIdentity = {
      'id-local-no-tabs': metaRow('local-no-tabs', LOCAL_EXECUTION_HOST_ID, 'inst-local-no-tabs'),
      'id-local-keeper': metaRow('local-keeper', LOCAL_EXECUTION_HOST_ID, 'inst-local-keeper'),
      'id-ssh-shared': metaRow('ssh-shared', sshHost, 'inst-ssh-shared')
    }
    state.workspaceSession.tabsByWorktree = {
      [sharedPathId]: [
        {
          id: 'tab-local-keeper',
          ptyId: null,
          worktreeId: sharedPathId,
          title: 'Local Keeper',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    }
    // Intentionally leave sshHost without a persisted workspaceSessionsByHostId partition.

    const store = createInMemoryStore(state)
    const gone: {
      hostId: ExecutionHostId
      workspaceKey: string
      instanceId?: string
      localMetaPresentDuringNotify: boolean
    }[] = []
    const unsub = onOwnershipItemGone((event) => {
      if (event.kind === 'workspace') {
        gone.push({
          hostId: event.hostId,
          workspaceKey: event.workspaceKey,
          ...(event.instanceId !== undefined ? { instanceId: event.instanceId } : {}),
          localMetaPresentDuringNotify: store.getWorktreeMeta(localNoTabs) !== undefined
        })
      }
    })
    try {
      store.removeWorktreeMetaBatch([
        hostWorktreeTarget({ id: localNoTabs, hostId: LOCAL_EXECUTION_HOST_ID }),
        // Duplicate pair in the same batch must notify only once.
        hostWorktreeTarget({ id: localNoTabs, hostId: LOCAL_EXECUTION_HOST_ID }),
        // Explicit SSH owner ahead of conflicting local legacy stamp.
        hostWorktreeTarget({ id: sharedPathId, hostId: sshHost }),
        // No metadata and no session partition on SSH host must still notify.
        hostWorktreeTarget({ id: sshNoPartition, hostId: sshHost })
      ])
      expect(store.removeUnhostedWorktreeMeta(unhostedId)).toBe(true)
    } finally {
      unsub()
    }

    expect(gone).toEqual([
      {
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: localNoTabs,
        instanceId: 'inst-local-no-tabs',
        localMetaPresentDuringNotify: false
      },
      {
        hostId: sshHost,
        workspaceKey: sharedPathId,
        instanceId: 'inst-ssh-shared',
        localMetaPresentDuringNotify: false
      },
      {
        hostId: sshHost,
        workspaceKey: sshNoPartition,
        localMetaPresentDuringNotify: false
      }
    ])
    // Same-ID workspace on the surviving local host retains both metadata and session tabs.
    expect(store.peekWorktreeMetaForHost(sharedPathId, LOCAL_EXECUTION_HOST_ID)?.instanceId).toBe(
      'inst-local-keeper'
    )
    expect(
      store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID).tabsByWorktree[sharedPathId]
    ).toHaveLength(1)
  })
})
