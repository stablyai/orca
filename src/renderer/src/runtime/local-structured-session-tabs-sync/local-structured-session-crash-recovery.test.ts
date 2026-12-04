import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { UNRESOLVED_OWNER_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type {
  RuntimeMobileSessionTabsRemovedResult,
  RuntimeMobileSessionTabsResult
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { namesSameLocalDirectory } from '../../../../shared/worktree/local-directory-identity'
import type {
  DetectedWorktree,
  DetectedWorktreeListResult,
  Worktree
} from '../../../../shared/worktree/types'
import {
  activateStructuredAgentSessionById,
  findStructuredAgentSessionTab
} from '../../lib/agent-session/structured-agent-session-tab-activation'
import { getExecutionHostIdForWorktree } from '../../lib/workspace/ownership/worktree-runtime-owner'
import { useAppStore } from '../../store/index'
import { purgeHydratedWorktrees } from '../../store/slices/worktrees/listing/hydrated-worktree-purge'
import { getRemovedWorktreeIdsAfterAuthoritativeScan } from '../../store/slices/worktrees/listing/worktree-purge-ids'
import type { WorktreeRefreshResult } from '../../store/slices/worktrees/listing/worktree-refresh-result'
import type { WorktreePurgeTargets } from '../../store/slices/worktrees/teardown/worktree-purge-target'
import type { AppState } from '../../store/types'
import { setLocalRuntimeCapabilitiesForTests } from '../hosts/capabilities/local-runtime-capabilities'
import { restoreLocalStructuredChatsAtStartup } from '../native-chat/local-sessions/local-structured-chats'
import {
  localStructuredSessionEpochHistoryByWorktree,
  localStructuredSessionVersionByWorktree
} from './inventory-generation-fence'
import {
  reconcileAliasedLocalStructuredSessionsAfterCatalogHydration,
  resolveLocalStructuredSessionCatalogWorktreeId
} from './local-structured-session-worktree-alias'
import { applyLocalStructuredSessionTabSnapshots } from './snapshot-apply'
import { startLocalStructuredSessionTabsSync } from './subscription'

function makeRepo(overrides: Partial<Repo> = {}): Repo {
  return {
    id: 'repo-1',
    path: 'C:/Users/Hiro/proj',
    displayName: 'proj',
    badgeColor: '',
    addedAt: 0,
    ...overrides
  }
}

function makeWorktree(overrides: Partial<Worktree> = {}): Worktree {
  return {
    id: 'repo-1::C:/Users/Hiro/proj',
    repoId: 'repo-1',
    path: 'C:/Users/Hiro/proj',
    head: 'abc',
    branch: 'main',
    isBare: false,
    isMainWorktree: true,
    displayName: 'proj',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ...overrides
  }
}

function makeDetectedWorktree(overrides: Partial<DetectedWorktree> = {}): DetectedWorktree {
  return {
    ...makeWorktree(overrides),
    ownership: 'orca-managed',
    selectedCheckout: true,
    visible: true,
    ...overrides
  }
}

function makeDetectedResult(
  repoId: string,
  worktrees: DetectedWorktree[]
): DetectedWorktreeListResult {
  return {
    repoId,
    authoritative: true,
    source: 'git',
    worktrees
  }
}

function createSyncState(overrides: Partial<AppState> = {}): AppState {
  return {
    ...useAppStore.getState(),
    repos: [makeRepo()],
    worktreesByRepo: {},
    detectedWorktreesByRepo: {},
    folderWorkspaces: [],
    tabsByWorktree: {},
    unifiedTabsByWorktree: {},
    groupsByWorktree: {},
    layoutByWorktree: {},
    activeGroupIdByWorktree: {},
    activeTabIdByWorktree: {},
    activeTabTypeByWorktree: {},
    tabBarOrderByWorktree: {},
    browserTabsByWorktree: {},
    activeBrowserTabIdByWorktree: {},
    activeFileIdByWorktree: {},
    openFiles: [],
    terminalLayoutsByTabId: {},
    runtimePaneTitlesByTabId: {},
    runtimePaneTitleAuthoritativeRevisionByTabId: {},
    ...overrides
  }
}

function structuredChatSnapshot(
  worktree: string,
  sessionId = 'session-a',
  snapshotVersion = 1,
  publicationEpoch = 'structured:1'
): RuntimeMobileSessionTabsResult {
  return {
    worktree,
    publicationEpoch,
    snapshotVersion,
    activeGroupId: null,
    activeTabId: `agent-session:${sessionId}`,
    activeTabType: 'agent-session',
    tabs: [
      {
        type: 'agent-session',
        id: `agent-session:${sessionId}`,
        sessionId,
        agent: 'antigravity',
        title: 'Antigravity',
        isActive: true
      }
    ]
  }
}

function refreshEntry(repoId: string, result: DetectedWorktreeListResult): WorktreeRefreshResult {
  return {
    repoId,
    hostId: 'local',
    refresh: {
      status: 'admitted',
      executionHostId: 'local',
      result
    }
  }
}

describe('local structured session crash-recovery invariants (#55990)', () => {
  beforeEach(() => {
    localStructuredSessionVersionByWorktree.clear()
    localStructuredSessionEpochHistoryByWorktree.clear()
    setLocalRuntimeCapabilitiesForTests(null)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('resolves unstamped local detected worktrees as local while keeping conflicting detected owners unresolved', () => {
    const worktreeId = 'repo-1::C:/Users/Hiro/proj'
    const unstampedState = createSyncState({
      detectedWorktreesByRepo: {
        'repo-1': makeDetectedResult('repo-1', [makeDetectedWorktree({ id: worktreeId })])
      }
    })

    expect(getExecutionHostIdForWorktree(unstampedState, worktreeId)).toBe('local')
    const applied = applyLocalStructuredSessionTabSnapshots(unstampedState, [
      structuredChatSnapshot(worktreeId)
    ])
    expect(applied.unifiedTabsByWorktree[worktreeId]?.map((tab) => tab.entityId)).toEqual([
      'session-a'
    ])

    const conflictingState = createSyncState({
      detectedWorktreesByRepo: {
        'repo-1': makeDetectedResult('repo-1', [
          makeDetectedWorktree({ id: worktreeId, hostId: 'local' }),
          makeDetectedWorktree({ id: worktreeId, hostId: 'runtime:env-1' })
        ])
      }
    })
    expect(getExecutionHostIdForWorktree(conflictingState, worktreeId)).toBe(
      UNRESOLVED_OWNER_HOST_ID
    )
    const dropped = applyLocalStructuredSessionTabSnapshots(conflictingState, [
      structuredChatSnapshot(worktreeId)
    ])
    expect(dropped.unifiedTabsByWorktree[worktreeId]).toBeUndefined()
  })

  it('remaps Windows backslash snapshots, tracks sourceWorktree across epoch rotations and last-chat closes, and lets canonical publishers take over', () => {
    vi.stubGlobal('window', { api: { platform: { get: () => ({ platform: 'win32' }) } } })
    const canonicalId = 'repo-1::C:/Users/Hiro/proj'
    const dbAliasId = 'repo-1::C:\\Users\\Hiro\\proj'
    const baseState = createSyncState({
      detectedWorktreesByRepo: {
        'repo-1': makeDetectedResult('repo-1', [makeDetectedWorktree({ id: canonicalId })])
      }
    })

    const restored = applyLocalStructuredSessionTabSnapshots(baseState, [
      structuredChatSnapshot(dbAliasId, 'session-a', 1, 'structured:1')
    ])
    expect(restored.unifiedTabsByWorktree[canonicalId]?.map((tab) => tab.entityId)).toEqual([
      'session-a'
    ])
    expect(restored.unifiedTabsByWorktree[dbAliasId]).toBeUndefined()

    // Epoch rotation from the same remapped source updates canonical cleanly.
    const rotated = applyLocalStructuredSessionTabSnapshots(restored, [
      structuredChatSnapshot(dbAliasId, 'session-a-2', 1, 'structured:2')
    ])
    expect(rotated.unifiedTabsByWorktree[canonicalId]?.map((tab) => tab.entityId)).toEqual([
      'session-a-2'
    ])

    // Last-chat close retraction follows recorded sourceWorktree while that alias owns canonical.
    const closeRetraction: RuntimeMobileSessionTabsRemovedResult = {
      worktree: dbAliasId,
      publicationEpoch: 'structured:2',
      snapshotVersion: 2,
      activeGroupId: null,
      activeTabId: null,
      activeTabType: null,
      tabs: [],
      removed: true
    }
    const afterClose = applyLocalStructuredSessionTabSnapshots(rotated, [closeRetraction])
    expect(afterClose.unifiedTabsByWorktree[canonicalId] ?? []).toEqual([])

    // Re-seed alias, then let an independent canonical publisher with the same epoch/version take over cleanly.
    const reseeded = applyLocalStructuredSessionTabSnapshots(baseState, [
      structuredChatSnapshot(dbAliasId, 'session-a', 1, 'structured:3')
    ])
    const canonicalTakeover = applyLocalStructuredSessionTabSnapshots(reseeded, [
      structuredChatSnapshot(canonicalId, 'session-b', 1, 'structured:3')
    ])
    expect(
      canonicalTakeover.unifiedTabsByWorktree[canonicalId]?.map((tab) => tab.entityId)
    ).toEqual(['session-b'])

    // Once canonical owns the slot, an absorbed-alias retraction never deletes canonical tabs.
    const absorbedRetraction: RuntimeMobileSessionTabsRemovedResult = {
      worktree: dbAliasId,
      publicationEpoch: 'structured:3',
      snapshotVersion: 2,
      activeGroupId: null,
      activeTabId: null,
      activeTabType: null,
      tabs: [],
      removed: true
    }
    const afterAbsorb = applyLocalStructuredSessionTabSnapshots(canonicalTakeover, [
      absorbedRetraction
    ])
    expect(afterAbsorb.unifiedTabsByWorktree[canonicalId]?.map((tab) => tab.entityId)).toEqual([
      'session-b'
    ])
  })

  it('rejects dual-remote workspaces on both exact and alias snapshots and never evicts a separate canonical publisher', () => {
    const canonicalId = 'repo-1::C:/Users/Hiro/proj'
    const aliasId = 'repo-1::C:\\Users\\Hiro\\proj'

    const dualRemoteState = createSyncState({
      repos: [
        makeRepo({ executionHostId: 'runtime:env-a' }),
        makeRepo({ executionHostId: 'runtime:env-b' })
      ],
      worktreesByRepo: {
        'repo-1': [
          makeWorktree({ id: canonicalId, hostId: 'runtime:env-a' }),
          makeWorktree({ id: canonicalId, hostId: 'runtime:env-b' })
        ]
      }
    })
    expect(resolveLocalStructuredSessionCatalogWorktreeId(dualRemoteState, aliasId, 'win32')).toBe(
      aliasId
    )
    const exactRejected = applyLocalStructuredSessionTabSnapshots(dualRemoteState, [
      structuredChatSnapshot(canonicalId)
    ])
    expect(exactRejected.unifiedTabsByWorktree[canonicalId]).toBeUndefined()

    const localState = createSyncState({
      detectedWorktreesByRepo: {
        'repo-1': makeDetectedResult('repo-1', [makeDetectedWorktree({ id: canonicalId })])
      }
    })
    const initial = applyLocalStructuredSessionTabSnapshots(localState, [
      structuredChatSnapshot(canonicalId, 'session-b', 1, 'structured:9'),
      structuredChatSnapshot(aliasId, 'session-a', 1, 'structured:9')
    ])
    const updated = applyLocalStructuredSessionTabSnapshots(initial, [
      structuredChatSnapshot(aliasId, 'session-a', 2, 'structured:9')
    ])
    expect(updated.unifiedTabsByWorktree[canonicalId]?.map((tab) => tab.entityId)).toEqual([
      'session-b'
    ])
    expect(updated.unifiedTabsByWorktree[aliasId]?.map((tab) => tab.entityId)).toEqual([
      'session-a'
    ])
  })

  it('uses one platform-aware directory identity across Windows, Linux, and macOS', () => {
    expect(namesSameLocalDirectory('repo-1::C:\\Übel\\repo', 'repo-1::c:/übel/repo', 'win32')).toBe(
      true
    )
    expect(namesSameLocalDirectory('repo-1::C:/İ', 'repo-1::C:/i\u0307', 'win32')).toBe(false)
    expect(
      namesSameLocalDirectory('repo-1:://srv/repo/Task', 'repo-1:://srv/repo/task', 'linux')
    ).toBe(false)
    expect(namesSameLocalDirectory('repo-1::/tmp/KK', 'repo-1::/tmp/KK', 'linux')).toBe(false)
    expect(
      namesSameLocalDirectory(
        'repo-1::/v/ア\u30d5\u309aリ/task',
        'repo-1::/v/ア\u30d7リ/task',
        'linux'
      )
    ).toBe(false)
    expect(
      namesSameLocalDirectory(
        'repo-1::/v/ア\u30d5\u309aリ/task',
        'repo-1::/v/ア\u30d7リ/task',
        'darwin'
      )
    ).toBe(true)
  })

  it('batches late-catalog alias migration in two calls, preserves retired epochs, and protects alias drafts in both per-repo and final purges', () => {
    const canonicalId = 'repo-1::C:/Users/Hiro/proj'
    const dbAliasId = 'repo-1::C:\\Users\\Hiro\\proj'
    vi.stubGlobal('window', { api: { platform: { get: () => ({ platform: 'win32' }) } } })

    const localDetectedResult = makeDetectedResult('repo-1', [
      makeDetectedWorktree({ id: canonicalId })
    ])
    let state = applyLocalStructuredSessionTabSnapshots(createSyncState(), [
      structuredChatSnapshot(dbAliasId, 'session-old', 1, 'structured:1')
    ])
    state = applyLocalStructuredSessionTabSnapshots(state, [
      structuredChatSnapshot(dbAliasId, 'session-a', 1, 'structured:2')
    ])
    state = {
      ...state,
      detectedWorktreesByRepo: { 'repo-1': localDetectedResult },
      tabsByWorktree: { [dbAliasId]: [] }
    }

    // Per-repo authoritative scan purge must not remove a confirmed local alias.
    expect(
      getRemovedWorktreeIdsAfterAuthoritativeScan(
        { ...state, hasHydratedWorktreePurge: false },
        'repo-1',
        localDetectedResult,
        'local'
      )
    ).toEqual([])

    const batchCalls: number[] = []
    reconcileAliasedLocalStructuredSessionsAfterCatalogHydration(
      () => state,
      (snapshots, options) => {
        batchCalls.push(snapshots.length)
        state = applyLocalStructuredSessionTabSnapshots(
          state,
          snapshots,
          undefined,
          undefined,
          options
        )
      },
      'win32'
    )
    expect(batchCalls).toEqual([1, 1])
    expect(state.unifiedTabsByWorktree[canonicalId]?.map((tab) => tab.entityId)).toEqual([
      'session-a'
    ])
    expect(state.unifiedTabsByWorktree[dbAliasId] ?? []).toEqual([])

    // Retired epoch 1 from before migration must stay rejected after migration.
    const replayedOld = applyLocalStructuredSessionTabSnapshots(state, [
      structuredChatSnapshot(dbAliasId, 'session-old', 1, 'structured:1')
    ])
    expect(replayedOld.unifiedTabsByWorktree[canonicalId]?.map((tab) => tab.entityId)).toEqual([
      'session-a'
    ])

    // Final hydration purge protects the confirmed local alias even when a paired host also publishes canonicalId.
    const dualHostDetected = makeDetectedResult('repo-1', [
      makeDetectedWorktree({ id: canonicalId }),
      makeDetectedWorktree({
        id: canonicalId,
        hostId: 'runtime:env-1',
        runtimeOwnerEnvironmentId: 'env-1'
      })
    ])
    const purgedIds: string[] = []
    let storeState: AppState = {
      ...state,
      detectedWorktreesByRepo: { 'repo-1': dualHostDetected },
      hasHydratedWorktreePurge: false,
      workspaceSessionReady: true,
      hydrationSucceeded: true,
      purgeWorktreeTerminalState: (targets: WorktreePurgeTargets) => {
        for (const target of targets) {
          purgedIds.push(typeof target === 'string' ? target : target.id)
        }
      }
    }
    purgeHydratedWorktrees(
      (patch) => {
        const resolved = typeof patch === 'function' ? patch(storeState) : patch
        storeState = { ...storeState, ...resolved }
      },
      () => storeState,
      [refreshEntry('repo-1', dualHostDetected)]
    )
    expect(purgedIds).toEqual([])
  })

  it('finds and activates an aliased local chat tab under the canonical key while keeping the host ID for RPCs', () => {
    const canonicalId = 'repo-1::C:/Users/Hiro/proj'
    const dbAliasId = 'repo-1::C:\\Users\\Hiro\\proj'
    const prevState = useAppStore.getState()
    const callSpy = vi.fn(() => Promise.resolve({ ok: true, result: {} }))
    vi.stubGlobal('window', {
      api: {
        platform: { get: () => ({ platform: 'win32' }) },
        runtime: { call: callSpy }
      }
    })
    try {
      const restored = applyLocalStructuredSessionTabSnapshots(
        createSyncState({
          detectedWorktreesByRepo: {
            'repo-1': makeDetectedResult('repo-1', [makeDetectedWorktree({ id: canonicalId })])
          }
        }),
        [structuredChatSnapshot(dbAliasId)]
      )
      const focusGroup = vi.fn()
      const activateTab = vi.fn()
      const setActiveTabType = vi.fn()
      useAppStore.setState({
        repos: restored.repos,
        detectedWorktreesByRepo: restored.detectedWorktreesByRepo,
        unifiedTabsByWorktree: restored.unifiedTabsByWorktree,
        groupsByWorktree: restored.groupsByWorktree,
        focusGroup,
        activateTab,
        setActiveTabType
      })

      const found = findStructuredAgentSessionTab(useAppStore.getState().unifiedTabsByWorktree, {
        workspaceId: dbAliasId,
        sessionId: 'session-a',
        target: { kind: 'local' }
      })
      expect(found?.worktreeId).toBe(canonicalId)

      const activated = activateStructuredAgentSessionById({
        worktreeId: dbAliasId,
        sessionId: 'session-a',
        target: { kind: 'local' }
      })
      expect(activated).toBe(true)
      expect(activateTab).toHaveBeenCalledWith(found?.id, { worktreeId: canonicalId })
      expect(callSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'session.tabs.activate',
          params: expect.objectContaining({ worktree: `id:${dbAliasId}` })
        })
      )
    } finally {
      useAppStore.setState(prevState, true)
    }
  })

  it('bounds held-sessions check + inventory restore, forwards timeoutMs to main, and fences late authoritative replies', async () => {
    vi.useFakeTimers()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    vi.stubGlobal('window', {
      location: { protocol: 'file:', href: 'file:///index.html' },
      api: {
        app: {
          holdsStructuredAgentSessions: vi.fn(() => new Promise(() => {})),
          onStructuredAgentSessionsHeldChanged: vi.fn(() => () => {})
        },
        runtime: { getStatus: vi.fn(), call: vi.fn() }
      }
    })
    const hungHeld = restoreLocalStructuredChatsAtStartup(
      { agentDefaultSurface: 'terminal' },
      (restore) => restore(),
      undefined,
      100
    )
    await vi.advanceTimersByTimeAsync(100)
    await expect(hungHeld).resolves.toBeUndefined()

    let resolveListAll!: (value: unknown) => void
    const callSpy = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveListAll = resolve
        })
    )
    const prevState = useAppStore.getState()
    const canonicalId = 'repo-1::C:/Users/Hiro/proj'
    useAppStore.setState({
      repos: [makeRepo()],
      unifiedTabsByWorktree: {},
      groupsByWorktree: {}
    })
    vi.stubGlobal('window', {
      location: { protocol: 'file:', href: 'file:///index.html' },
      api: {
        app: {
          holdsStructuredAgentSessions: vi.fn(() => Promise.resolve(true)),
          onStructuredAgentSessionsHeldChanged: vi.fn(() => () => {})
        },
        runtime: {
          getStatus: vi.fn(() => Promise.resolve({ capabilities: [] })),
          call: callSpy
        }
      }
    })
    try {
      const pendingRestore = restoreLocalStructuredChatsAtStartup(
        { agentDefaultSurface: 'chat' },
        (restore) => restore(),
        undefined,
        100
      )
      await vi.advanceTimersByTimeAsync(100)
      await expect(pendingRestore).resolves.toBeUndefined()
      expect(callSpy).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'session.tabs.listAll', timeoutMs: expect.any(Number) })
      )

      const withNewer = applyLocalStructuredSessionTabSnapshots(useAppStore.getState(), [
        structuredChatSnapshot(canonicalId, 'session-b', 2, 'renderer:2')
      ])
      useAppStore.setState({
        unifiedTabsByWorktree: withNewer.unifiedTabsByWorktree,
        groupsByWorktree: withNewer.groupsByWorktree
      })

      resolveListAll({
        ok: true,
        result: {
          authoritative: true,
          snapshots: [structuredChatSnapshot(canonicalId, 'session-a', 1, 'structured:1')]
        }
      })
      await Promise.resolve()
      await Promise.resolve()

      expect(
        useAppStore.getState().unifiedTabsByWorktree[canonicalId]?.map((tab) => tab.entityId)
      ).toEqual(['session-b'])
    } finally {
      useAppStore.setState(prevState, true)
      warnSpy.mockRestore()
    }
  })

  it('uses cached capabilities without waiting on pending getStatus, recovers past 9s, and backs off on flapping streams without listAll', async () => {
    vi.useFakeTimers()
    setLocalRuntimeCapabilitiesForTests([STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY])
    const pendingGetStatus = vi.fn(() => new Promise(() => {}))
    const subscribe = vi.fn(async () => ({ unsubscribe: vi.fn() }))
    vi.stubGlobal('window', {
      location: { protocol: 'file:', href: 'file:///' },
      api: { runtime: { getStatus: pendingGetStatus, call: vi.fn(), subscribe } }
    })
    let disposed = false
    let unsubscribe = (): void => {}
    await startLocalStructuredSessionTabsSync({
      isDisposed: () => disposed,
      setUnsubscribe: (next) => {
        unsubscribe = next
      }
    })
    expect(subscribe).toHaveBeenCalledTimes(1)
    expect(pendingGetStatus).not.toHaveBeenCalled()
    disposed = true
    unsubscribe()

    setLocalRuntimeCapabilitiesForTests(null)
    const startedAt = Date.now()
    const getStatus = vi.fn(async () => {
      if (Date.now() - startedAt < 9000) {
        throw new Error('runtime starting')
      }
      return { capabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY] }
    })
    const call = vi.fn(async () => ({ ok: true, result: { snapshots: [] } }))
    const flappingSubscribe = vi.fn(async (_req, onFrame) => {
      onFrame({ ok: true, result: { type: 'snapshots', snapshots: [] } })
      const timer = setTimeout(() => onFrame({ ok: true, result: { type: 'end' } }), 1)
      return { unsubscribe: () => clearTimeout(timer) }
    })
    vi.stubGlobal('window', {
      location: { protocol: 'file:', href: 'file:///' },
      api: { runtime: { getStatus, call, subscribe: flappingSubscribe } }
    })

    disposed = false
    const sync = startLocalStructuredSessionTabsSync({
      isDisposed: () => disposed,
      setUnsubscribe: (next) => {
        unsubscribe = next
      }
    })
    await vi.advanceTimersByTimeAsync(16_000)
    await sync
    expect(flappingSubscribe).toHaveBeenCalledTimes(1)

    flappingSubscribe.mockClear()
    call.mockClear()
    await vi.advanceTimersByTimeAsync(5_020)
    expect(call).not.toHaveBeenCalled()
    expect(flappingSubscribe.mock.calls.length).toBeLessThanOrEqual(5)

    disposed = true
    unsubscribe()
  })
})
