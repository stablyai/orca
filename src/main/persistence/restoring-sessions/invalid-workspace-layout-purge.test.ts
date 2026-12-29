import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
import { onOwnershipItemGone } from '../window-ownership-item-gone'
import type { ProfileStateAuthority } from '../loading-store/profile-writing/profile-state-authority'
import { Store } from '../loading-store/store'
import { registerHostCatalogHandlers } from '../../ipc/worktrees/listing/register-host-catalog-handlers'
import {
  removeDeletedCheckoutMetadataAndTransientState,
  removeWorktreeMetadataAndTransientState
} from '../../workspaces/removal/execution/worktree-removal-ownership'
import { recordRemoteLayoutFrame } from '../../remote-layout-snapshot/remote-layout-snapshot-recorder'
import { WindowOwnershipService } from '../../runtime/window-ownership/window-ownership'
import {
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  projectIdentityOf,
  type WindowClaim
} from '../../../shared/window-ownership/window-claims'
import type { IpcHandleRegistrar } from '../../ipc/lazy-ipc-handle-group'
import { dropWorkspacesTheListingInvalidates } from './invalid-workspace-layout-purge'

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
      parts: {
        sessions: {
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
    dropWorkspacesTheListingInvalidates(store, {
      ...authoritative,
      keptWorktreeIds: ['repo-a::/wt/a2']
    })
    expect(removed).toEqual([])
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

  function createInMemoryStore(
    state: PersistedState,
    writeSerializedState: ProfileStateAuthority['writeSerializedState'] = () => {}
  ): Store {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-batch-removal-'))
    installFakeAppEnvironment({ getPath: () => tempDir })
    const authority: ProfileStateAuthority = {
      readSerializedState: () => undefined,
      writeSerializedState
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

  function getForgetRemovedHandler(store: Store) {
    const ipcHandlers = new Map<string, Parameters<IpcHandleRegistrar['handle']>[1]>()
    registerHostCatalogHandlers(
      { store },
      {
        handle: (channel, handler) => {
          ipcHandlers.set(channel, handler)
        }
      }
    )

    return ipcHandlers.get('worktrees:forgetRemovedForExecutionHost')!
  }

  const layout = (worktree: string) => ({
    worktree,
    publicationEpoch: 'epoch',
    snapshotVersion: 1,
    activeGroupId: null,
    activeTabId: null,
    activeTabType: null,
    tabs: []
  })

  it('uses newer absence evidence while preserving a replacement published after the request scan', () => {
    const state = getDefaultPersistedState('/tmp/orca-paired-layout')
    state.repos = [
      {
        id: 'repo',
        path: '/repo',
        displayName: 'Repo',
        badgeColor: '#000000',
        addedAt: 1,
        executionHostId: 'runtime:one'
      }
    ]
    const removed = 'repo::/wt/removed'
    const kept = 'repo::/wt/kept'
    const recreated = 'repo::/wt/recreated'
    state.remoteLayoutSnapshots = {
      one: {
        workspaces: {
          [removed]: layout(removed),
          [kept]: layout(kept),
          [recreated]: layout(recreated)
        }
      },
      two: { workspaces: { [removed]: layout(removed) } }
    }
    const store = createInMemoryStore(state)
    const snapshots = store.parts.remoteLayoutSnapshots
    const scanRevision = snapshots.beginWorktreeScan()
    snapshots.forgetWorkspaceThroughScan('one', 'repo', removed, scanRevision)
    expect(snapshots.getRemoteLayoutSnapshotWorkspace('one', removed)).toEqual(layout(removed))
    expect(
      snapshots.recordWorktreeScan('one', scanRevision, {
        repoId: 'repo',
        authoritative: true,
        source: 'git',
        worktrees: [{ id: kept }]
      })
    ).toBe(true)
    snapshots.forgetWorkspaceThroughScan('one', 'repo', kept, scanRevision)
    expect(snapshots.getRemoteLayoutSnapshotWorkspace('one', kept)).toEqual(layout(kept))
    const replacement = {
      ...layout(recreated),
      publicationEpoch: 'replacement',
      snapshotVersion: 2
    }
    snapshots.setRemoteLayoutSnapshotWorkspace('one', recreated, replacement, 'now')
    expect(
      snapshots.recordWorktreeScan('one', snapshots.beginWorktreeScan(), {
        repoId: 'repo',
        authoritative: true,
        source: 'git',
        worktrees: [{ id: kept }]
      })
    ).toBe(true)
    Reflect.apply(getForgetRemovedHandler(store), undefined, [
      undefined,
      {
        repoId: 'repo',
        executionHostId: 'runtime:one',
        worktreeIds: [removed, recreated],
        remoteLayoutScanRevision: scanRevision
      }
    ])
    expect(store.parts.remoteLayoutSnapshots.getRemoteLayoutSnapshots()).toEqual({
      one: { workspaces: { [kept]: layout(kept), [recreated]: replacement } },
      two: { workspaces: { [removed]: layout(removed) } }
    })
  })

  it.each(['updated', 'snapshots'] as const)(
    'preserves a paired layout identically republished in a %s frame after an absence scan',
    async (type) => {
      const state = getDefaultPersistedState('/tmp/orca-paired-layout')
      const worktreeId = 'repo::/wt/returned'
      state.remoteLayoutSnapshots = { one: { workspaces: { [worktreeId]: layout(worktreeId) } } }
      const writeSerializedState = vi.fn()
      const store = createInMemoryStore(state, writeSerializedState)
      const snapshots = store.parts.remoteLayoutSnapshots
      const revision = snapshots.beginWorktreeScan()
      expect(
        snapshots.recordWorktreeScan('one', revision, {
          repoId: 'repo',
          authoritative: true,
          source: 'git',
          worktrees: []
        })
      ).toBe(true)

      // Establish a durable baseline so the tracked flush only writes newly pending changes.
      await store.flushPendingOrThrowAsync({ trackedOnly: true })
      writeSerializedState.mockClear()

      recordRemoteLayoutFrame(snapshots, 'one', 'session.tabs.subscribeAll', {
        id: 'subscription',
        ok: true,
        _meta: { runtimeId: 'one' },
        result:
          type === 'updated'
            ? { type, ...layout(worktreeId) }
            : { type, snapshots: [layout(worktreeId)] }
      })
      await store.flushPendingOrThrowAsync({ trackedOnly: true })
      expect(writeSerializedState).not.toHaveBeenCalled()
      snapshots.forgetWorkspaceThroughScan('one', 'repo', worktreeId, revision)

      expect(snapshots.getRemoteLayoutSnapshotWorkspace('one', worktreeId)).toEqual(
        layout(worktreeId)
      )
    }
  )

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
    store.parts.metadata.removeWorktreeMetaBatch([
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

  it('scan cleanup leaves window claims open while confirmed delete and explicit forget close them', async () => {
    const sshHost: ExecutionHostId = 'ssh:box-2'
    const state = getDefaultPersistedState('/tmp/orca-meta-gone')
    state.repos = [
      {
        id: 'repo-scan',
        path: '/remote/repo-scan',
        displayName: 'Remote Scan Repo',
        badgeColor: '#000000',
        addedAt: 1,
        connectionId: 'box-2',
        executionHostId: sshHost
      }
    ]
    const scannedSshId = 'repo-scan::/wt/scanned'
    const deletedLocalId = 'repo-a::/wt/deleted-no-tabs'
    const forgottenSshId = 'repo-a::/wt/shared-path'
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
      [scannedSshId]: metaRow('scanned-ssh', sshHost, 'inst-scanned-ssh'),
      [deletedLocalId]: metaRow('local-no-tabs', LOCAL_EXECUTION_HOST_ID, 'inst-local-delete'),
      [forgottenSshId]: metaRow('local-keeper', LOCAL_EXECUTION_HOST_ID, 'inst-local-keeper'),
      [unhostedId]: metaRow('unhosted', undefined, 'inst-unhosted')
    }
    state.worktreeIdentityAliases = {
      [composeWorktreeHostIdentity(sshHost, scannedSshId)]: ['id-scanned-ssh'],
      [composeWorktreeHostIdentity(LOCAL_EXECUTION_HOST_ID, deletedLocalId)]: ['id-local-delete'],
      [composeWorktreeHostIdentity(LOCAL_EXECUTION_HOST_ID, forgottenSshId)]: ['id-local-keeper'],
      [composeWorktreeHostIdentity(sshHost, forgottenSshId)]: ['id-ssh-forget']
    }
    state.worktreeMetaByIdentity = {
      'id-scanned-ssh': metaRow('scanned-ssh', sshHost, 'inst-scanned-ssh'),
      'id-local-delete': metaRow('local-no-tabs', LOCAL_EXECUTION_HOST_ID, 'inst-local-delete'),
      'id-local-keeper': metaRow('local-keeper', LOCAL_EXECUTION_HOST_ID, 'inst-local-keeper'),
      'id-ssh-forget': metaRow('ssh-forget', sshHost, 'inst-ssh-forget')
    }
    state.workspaceSession.tabsByWorktree = {
      [forgottenSshId]: [
        {
          id: 'tab-local-keeper',
          ptyId: null,
          worktreeId: forgottenSshId,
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
    const closedWindows: string[] = []
    const liveWindows = new Set([
      'main',
      'win-scanned-ssh',
      'win-deleted-local',
      'win-forgotten-ssh',
      'win-local-keeper'
    ])
    const ownership = new WindowOwnershipService({
      windows: {
        isLive: (key) => liveWindows.has(key),
        isReady: (key) => liveWindows.has(key),
        openWindow: () => true,
        waitUntilReady: async () => true,
        destroyWindow: (key) => void liveWindows.delete(key),
        closeWindow: (key) => {
          liveWindows.delete(key)
          closedWindows.push(key)
        },
        focusWindow: () => true,
        requestRelease: async (_key, req) => ({ transferId: req.transferId, heldInput: {} }),
        notifyReleaseAborted: () => {},
        broadcastChanged: () => {},
        sendMoved: () => {},
        sendMoveFailed: () => {},
        getBounds: () => null,
        listRegisteredWindowKeys: () => [...liveWindows]
      },
      catalog: {
        getMembershipInput: () => ({ rows: [] }),
        getRestoreCatalogSnapshot: () => ({
          registeredProjects: new Set([
            projectIdentityOf(sshHost, 'repo-scan'),
            projectIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo-a'),
            projectIdentityOf(sshHost, 'repo-a')
          ]),
          existingFolderWorkspaces: new Set()
        }),
        hasProject: () => true,
        findWorkspaceRow: () => ({ exists: true, isArchived: false }),
        getMainActiveWorkspace: () => null,
        getMainActiveRepoId: () => null
      }
    })
    const persistedRecord = (windowKey: string, claim: WindowClaim) => ({
      windowKey,
      kind: 'workspace' as const,
      payload: {
        v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
        claims: [claim],
        view: { activeWorkspace: null, activeRepoId: null }
      }
    })
    await ownership.beginRestore(
      Promise.resolve([
        persistedRecord('win-scanned-ssh', {
          kind: 'workspace',
          hostId: sshHost,
          workspaceKey: scannedSshId,
          instanceId: 'inst-scanned-ssh'
        }),
        persistedRecord('win-deleted-local', {
          kind: 'workspace',
          hostId: LOCAL_EXECUTION_HOST_ID,
          workspaceKey: deletedLocalId,
          instanceId: 'inst-local-delete'
        }),
        persistedRecord('win-forgotten-ssh', {
          kind: 'workspace',
          hostId: sshHost,
          workspaceKey: forgottenSshId,
          instanceId: 'inst-ssh-forget'
        }),
        persistedRecord('win-local-keeper', {
          kind: 'workspace',
          hostId: LOCAL_EXECUTION_HOST_ID,
          workspaceKey: forgottenSshId,
          instanceId: 'inst-local-keeper'
        })
      ])
    )

    const gone: {
      hostId: ExecutionHostId
      workspaceKey: string
      instanceId?: string
      localMetaPresentDuringNotify: boolean
    }[] = []
    const unsub = onOwnershipItemGone((event) => {
      ownership.itemGone(event)
      if (event.kind === 'workspace') {
        gone.push({
          hostId: event.hostId,
          workspaceKey: event.workspaceKey,
          ...(event.instanceId !== undefined ? { instanceId: event.instanceId } : {}),
          localMetaPresentDuringNotify: store.getWorktreeMeta(deletedLocalId) !== undefined
        })
      }
    })
    const runtimeStub = { parts: { browser: { releaseRemovedWorktreeHostSessions: () => {} } } }
    try {
      // 1. Scan-based remote cleanup must NOT release window ownership or close the window.
      const forgetRemoved = getForgetRemovedHandler(store)
      expect(
        Reflect.apply(forgetRemoved, undefined, [
          undefined,
          {
            repoId: 'repo-scan',
            executionHostId: sshHost,
            worktreeIds: [scannedSshId]
          }
        ])
      ).toEqual({ forgottenWorktreeIds: [scannedSshId] })
      await ownership.waitForOwnershipSettled()
      expect(store.peekWorktreeMetaForHost(scannedSshId, sshHost)).toBeUndefined()
      expect(gone).toEqual([])
      expect(closedWindows).toEqual([])
      expect(ownership.claimsSnapshot().claims.map((c) => c.windowKey)).toContain('win-scanned-ssh')

      // 2. Confirmed local delete releases the claim and closes the solo window even without saved tabs.
      await removeDeletedCheckoutMetadataAndTransientState(
        { store, runtime: runtimeStub },
        deletedLocalId,
        LOCAL_EXECUTION_HOST_ID
      )
      // 3. Explicit forget on SSH host overrides conflicting local legacy stamp and closes only SSH's window.
      await removeWorktreeMetadataAndTransientState(
        { store, runtime: runtimeStub },
        forgottenSshId,
        sshHost
      )
      // 4. Unresolved owner never notifies ownership.
      expect(store.removeUnhostedWorktreeMeta(unhostedId)).toBe(true)
      await ownership.waitForOwnershipSettled()
    } finally {
      unsub()
    }

    expect(gone).toEqual([
      {
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: deletedLocalId,
        instanceId: 'inst-local-delete',
        localMetaPresentDuringNotify: false
      },
      {
        hostId: sshHost,
        workspaceKey: forgottenSshId,
        instanceId: 'inst-ssh-forget',
        localMetaPresentDuringNotify: false
      }
    ])
    expect(closedWindows).toEqual(['win-deleted-local', 'win-forgotten-ssh'])
    expect(ownership.claimsSnapshot().claims.map((c) => c.windowKey)).toEqual([
      'win-scanned-ssh',
      'win-local-keeper'
    ])
    // Same-ID workspace on the surviving local host retains both metadata and session tabs.
    expect(store.peekWorktreeMetaForHost(forgottenSshId, LOCAL_EXECUTION_HOST_ID)?.instanceId).toBe(
      'inst-local-keeper'
    )
    expect(
      store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID).tabsByWorktree[forgottenSshId]
    ).toHaveLength(1)
  })
})
