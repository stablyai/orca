import { describe, expect, it } from 'vitest'
import type {
  DetectedWorktree,
  DetectedWorktreeListResult
} from '../../../../../../shared/worktree/types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { TEST_REPO } from '../../../repos/repo.test-fixture'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { makeTabGroup, makeUnifiedTab } from '../../tabs/tab-group.test-fixture'
import { makeWorktree } from '../worktree.test-fixture'
import { mergeFetchedWorktrees } from './fetched-worktree-merge'

describe('fetched-worktree-prior-identity-migration', () => {
  const repoId = TEST_REPO.id
  const oldId = `${repoId}::/projects/git-store`
  const newId = `${repoId}::/projects/checkout`

  function makeSavedRow(
    id: string,
    path: string,
    priorWorktreeIds?: string[],
    hostId: ExecutionHostId = 'local'
  ): DetectedWorktree {
    return {
      ...makeWorktree({
        id,
        repoId,
        path,
        hostId,
        isMainWorktree: true,
        ...(priorWorktreeIds ? { priorWorktreeIds } : {})
      }),
      ownership: 'orca-managed',
      selectedCheckout: true,
      visible: true
    }
  }

  function publishListing(
    store: ReturnType<typeof createTestStore>,
    requestStarted: DetectedWorktree[],
    incoming: DetectedWorktree[],
    options: {
      hostId?: ExecutionHostId
      authoritative?: boolean
      source?: DetectedWorktreeListResult['source']
    } = {}
  ): void {
    const hostId = options.hostId ?? 'local'
    const result: DetectedWorktreeListResult = {
      repoId,
      authoritative: options.authoritative ?? true,
      source: options.source ?? 'git',
      worktrees: incoming,
      catalogVersion: { epoch: 'host', sequence: 2 }
    }
    mergeFetchedWorktrees(store.setState, store.getState, {
      repoId,
      hostId,
      ownerWasMissingAtStart: false,
      requestStartedWorktrees: requestStarted,
      refresh: { status: 'admitted', executionHostId: hostId, result }
    })
  }

  it('re-keys live renderer tabs, groups, terminal layouts, and active selection from priorWorktreeIds', () => {
    const oldRow = makeSavedRow(oldId, '/projects/git-store')
    const newRow = makeSavedRow(newId, '/projects/checkout', [oldId])
    const tab = makeUnifiedTab({
      id: 'tab-1',
      worktreeId: oldId,
      groupId: 'grp-1',
      contentType: 'terminal',
      entityId: 'tab-1',
      sortOrder: 0,
      createdAt: 100
    })
    const group = makeTabGroup({
      id: 'grp-1',
      worktreeId: oldId,
      activeTabId: 'tab-1',
      tabOrder: ['tab-1']
    })

    const store = createTestStore()
    seedStore(store, {
      activeRepoId: repoId,
      activeWorktreeId: oldId,
      activeWorkspaceKey: `worktree:${oldId}`,
      worktreesByRepo: { [repoId]: [oldRow] },
      tabsByWorktree: {
        [oldId]: [
          {
            id: 'tab-1',
            ptyId: 'pty-1',
            worktreeId: oldId,
            title: 'Terminal 1',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 100
          }
        ]
      },
      unifiedTabsByWorktree: { [oldId]: [tab] },
      groupsByWorktree: { [oldId]: [group] },
      layoutByWorktree: { [oldId]: { type: 'leaf', groupId: 'grp-1' } },
      activeGroupIdByWorktree: { [oldId]: 'grp-1' }
    })

    publishListing(store, [oldRow], [newRow])

    const state = store.getState()
    expect(state.activeWorktreeId).toBe(newId)
    expect(state.activeWorkspaceKey).toBe(`worktree:${newId}`)
    expect(state.tabsByWorktree[oldId]).toBeUndefined()
    expect(state.tabsByWorktree[newId]?.map((item) => [item.id, item.worktreeId])).toEqual([
      ['tab-1', newId]
    ])
    expect(state.unifiedTabsByWorktree[oldId]).toBeUndefined()
    expect(state.unifiedTabsByWorktree[newId]?.map((item) => [item.id, item.worktreeId])).toEqual([
      ['tab-1', newId]
    ])
    expect(state.groupsByWorktree[oldId]).toBeUndefined()
    expect(state.groupsByWorktree[newId]?.map((item) => [item.id, item.worktreeId])).toEqual([
      ['grp-1', newId]
    ])
    expect(state.layoutByWorktree[oldId]).toBeUndefined()
    expect(state.layoutByWorktree[newId]).toEqual({ type: 'leaf', groupId: 'grp-1' })
    expect(state.activeGroupIdByWorktree[oldId]).toBeUndefined()
    expect(state.activeGroupIdByWorktree[newId]).toBe('grp-1')
  })

  it('does not clobber tabs and layouts already saved under the destination worktree ID', () => {
    const oldRow = makeSavedRow(oldId, '/projects/git-store')
    const newRow = makeSavedRow(newId, '/projects/checkout', [oldId])
    const legacyTab = makeUnifiedTab({
      id: 'legacy-tab',
      worktreeId: oldId,
      groupId: 'grp-old',
      contentType: 'terminal',
      entityId: 'legacy-tab',
      sortOrder: 0,
      createdAt: 100
    })
    const existingTab = makeUnifiedTab({
      id: 'existing-tab',
      worktreeId: newId,
      groupId: 'grp-new',
      contentType: 'terminal',
      entityId: 'existing-tab',
      sortOrder: 0,
      createdAt: 200
    })

    const store = createTestStore()
    seedStore(store, {
      activeRepoId: repoId,
      activeWorktreeId: newId,
      worktreesByRepo: { [repoId]: [oldRow, newRow] },
      unifiedTabsByWorktree: {
        [oldId]: [legacyTab],
        [newId]: [existingTab]
      },
      groupsByWorktree: {
        [oldId]: [
          makeTabGroup({
            id: 'grp-old',
            worktreeId: oldId,
            activeTabId: 'legacy-tab',
            tabOrder: ['legacy-tab']
          })
        ],
        [newId]: [
          makeTabGroup({
            id: 'grp-new',
            worktreeId: newId,
            activeTabId: 'existing-tab',
            tabOrder: ['existing-tab']
          })
        ]
      },
      layoutByWorktree: {
        [oldId]: { type: 'leaf', groupId: 'grp-old' },
        [newId]: { type: 'leaf', groupId: 'grp-new' }
      },
      activeGroupIdByWorktree: {
        [oldId]: 'grp-old',
        [newId]: 'grp-new'
      }
    })

    publishListing(store, [oldRow, newRow], [newRow])

    const state = store.getState()
    expect(state.unifiedTabsByWorktree[newId]?.map((item) => item.id)).toEqual(['existing-tab'])
    expect(state.layoutByWorktree[newId]).toEqual({ type: 'leaf', groupId: 'grp-new' })
    expect(state.activeGroupIdByWorktree[newId]).toBe('grp-new')
  })

  it('skips prior-identity migration on non-authoritative or non-git listings', () => {
    const oldRow = makeSavedRow(oldId, '/projects/git-store')
    const newRow = makeSavedRow(newId, '/projects/checkout', [oldId])
    const store = createTestStore()
    seedStore(store, {
      activeRepoId: repoId,
      activeWorktreeId: oldId,
      worktreesByRepo: { [repoId]: [oldRow] },
      layoutByWorktree: { [oldId]: { type: 'leaf', groupId: 'grp-1' } }
    })

    publishListing(store, [oldRow], [newRow], {
      authoritative: false,
      source: 'metadata-fallback'
    })
    expect(store.getState().activeWorktreeId).toBe(oldId)
    expect(store.getState().layoutByWorktree[oldId]).toEqual({ type: 'leaf', groupId: 'grp-1' })
    expect(store.getState().layoutByWorktree[newId]).toBeUndefined()

    publishListing(store, [oldRow], [newRow], {
      authoritative: true,
      source: 'session-fallback'
    })
    expect(store.getState().layoutByWorktree[newId]).toBeUndefined()
  })

  it('prevents remote hosts from hijacking local layout buckets while migrating positively owned remote tabs', () => {
    const remoteHost: ExecutionHostId = 'ssh:remote-box'
    const remoteRepo = { ...TEST_REPO, connectionId: 'remote-box', executionHostId: remoteHost }
    const oldLocalRow = makeSavedRow(oldId, '/projects/git-store', undefined, 'local')
    const newRemoteRow = makeSavedRow(newId, '/projects/checkout', [oldId], remoteHost)

    const hijackStore = createTestStore()
    seedStore(hijackStore, {
      repos: [TEST_REPO, remoteRepo],
      activeRepoId: repoId,
      activeWorktreeId: oldId,
      activeWorkspaceExecutionHostId: 'local',
      worktreesByRepo: { [repoId]: [oldLocalRow] },
      tabsByWorktree: {
        [oldId]: [
          {
            id: 'local-tab',
            ptyId: 'pty-local',
            worktreeId: oldId,
            title: 'Local Terminal',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 100
          }
        ]
      },
      layoutByWorktree: { [oldId]: { type: 'leaf', groupId: 'grp-local' } }
    })

    publishListing(hijackStore, [], [newRemoteRow], { hostId: remoteHost })
    expect(hijackStore.getState().activeWorktreeId).toBe(oldId)
    expect(hijackStore.getState().tabsByWorktree[oldId]?.[0]?.id).toBe('local-tab')
    expect(hijackStore.getState().layoutByWorktree[newId]).toBeUndefined()

    const ownedStore = createTestStore()
    const oldRemoteRow = makeSavedRow(oldId, '/projects/git-store', undefined, remoteHost)
    const remoteTab = makeUnifiedTab({
      id: 'remote-tab',
      worktreeId: oldId,
      groupId: 'grp-remote',
      executionHostId: remoteHost,
      contentType: 'terminal',
      entityId: 'remote-tab',
      sortOrder: 0,
      createdAt: 100
    })
    seedStore(ownedStore, {
      repos: [remoteRepo],
      activeRepoId: repoId,
      activeWorktreeId: oldId,
      activeWorkspaceExecutionHostId: remoteHost,
      worktreesByRepo: { [repoId]: [oldRemoteRow] },
      unifiedTabsByWorktree: { [oldId]: [remoteTab] },
      groupsByWorktree: {
        [oldId]: [
          makeTabGroup({
            id: 'grp-remote',
            worktreeId: oldId,
            activeTabId: 'remote-tab',
            tabOrder: ['remote-tab']
          })
        ]
      },
      layoutByWorktree: { [oldId]: { type: 'leaf', groupId: 'grp-remote' } },
      activeGroupIdByWorktree: { [oldId]: 'grp-remote' }
    })

    publishListing(ownedStore, [oldRemoteRow], [newRemoteRow], { hostId: remoteHost })
    expect(ownedStore.getState().activeWorktreeId).toBe(newId)
    expect(ownedStore.getState().unifiedTabsByWorktree[newId]?.[0]?.id).toBe('remote-tab')
    expect(ownedStore.getState().layoutByWorktree[newId]).toEqual({
      type: 'leaf',
      groupId: 'grp-remote'
    })
  })
})
