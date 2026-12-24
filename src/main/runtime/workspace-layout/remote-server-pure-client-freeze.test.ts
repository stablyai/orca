// PR 4 tests: display-only offline last-seen store, upgrade/downgrade freeze lifecycle,
// main session:set/patch/patch-entries fence, recordRemoteLayoutFrame skip, and
// WorkspaceLayoutProjection + TerminalSurfaceIndex exclusion with full-recompute oracle.

import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import {
  LAYOUT_INTENTS_RUNTIME_CAPABILITY,
  LAYOUT_REMOTE_CLIENT_CAPABILITY
} from '../../../shared/workspace-layout/published-layout/layout-intents-capability'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { toRemoteRuntimePtyId } from '../../../shared/remote-runtime/remote-runtime-pty-id'
import type { BrowserPageAnnotation } from '../../../shared/browser/element-grab/browser-grab-types'
import type {
  PersistedBrowserPage,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import { pureClientDraftTabKey } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { WorkspaceLayoutStream } from '../terminal/surface/workspace-layout-stream'
import { MainSurfacePublisher } from '../terminal/surface/main-terminal-surface-publisher'
import { RemoteServerDesktopOverlayStore } from './remote-server-desktop-overlay-store'
import { RemoteServerPureClientPartitions } from './remote-server-pure-client-partitions'
import {
  projectLastSeenWorkspaceSession,
  REMOTE_SERVER_LAST_SEEN_FILE_NAME,
  RemoteServerLastSeenStore
} from './remote-server-last-seen-store'
import { RemoteServerLayoutManager } from './remote-server-layout-client'

const ipcHandlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      ipcHandlers.set(channel, handler)
    },
    removeHandler: (channel: string) => {
      ipcHandlers.delete(channel)
    }
  }
}))

import { ipcMain } from 'electron'
import { registerSessionHandlers } from '../../ipc/session'

beforeEach(() => {
  vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
})
afterEach(() => {
  vi.unstubAllEnvs()
})

const ENV_ID = 'env-pure-4'
const HOST_ID = toRuntimeExecutionHostId(ENV_ID)
const WS_REMOTE = 'repo-r::/srv/ws-1'
const WS_LOCAL = 'repo-l::/local/ws-1'
const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_2 = '22222222-2222-4222-8222-222222222222'

function makeStatusSnapshot(
  runtimeId: string,
  capabilities: readonly string[]
): Parameters<RemoteServerLayoutManager['handleStatus']>[0] {
  return {
    environmentId: ENV_ID,
    pairingRevision: 1,
    sequence: 1,
    checkedAt: 1,
    verification: 'verified',
    transport: 'ready',
    status: {
      runtimeId,
      capabilities: [...capabilities],
      rendererGraphEpoch: 0,
      graphStatus: 'ready',
      authoritativeWindowId: 1,
      liveTabCount: 0,
      liveLeafCount: 0
    }
  }
}

function makePublishedWorkspace(
  worktreeId: string,
  title = 'Remote Shell'
): PublishedWorkspaceLayout {
  return {
    worktreeId,
    groups: [{ id: 'g-1', tabIds: ['tab-term-1', 'tab-ed-1', 'tab-br-1'] }],
    tabs: [
      {
        id: 'tab-term-1',
        kind: 'terminal',
        entityId: 'tab-term-1',
        executionHostId: 'local',
        createdAt: 1,
        customTitle: title,
        color: null,
        terminal: {
          root: { type: 'leaf', leafId: LEAF_1 },
          panes: [{ leafId: LEAF_1, terminalHandle: 'h-live-1' }]
        }
      },
      {
        id: 'tab-ed-1',
        kind: 'editor',
        entityId: '/srv/ws-1/README.md',
        executionHostId: 'local',
        createdAt: 2,
        customTitle: null,
        color: null,
        editorView: {
          view: { mode: 'edit' },
          file: {
            filePath: '/srv/ws-1/README.md',
            relativePath: 'README.md',
            worktreeId,
            language: 'markdown'
          }
        }
      },
      {
        id: 'tab-br-1',
        kind: 'browser',
        entityId: 'br-1',
        executionHostId: 'local',
        createdAt: 3,
        customTitle: 'Docs',
        color: null
      }
    ],
    editorFiles: [
      {
        filePath: '/srv/ws-1/README.md',
        relativePath: 'README.md',
        language: 'markdown'
      }
    ],
    browserTabs: [
      {
        id: 'br-1',
        label: 'Docs',
        pageIds: ['page-1'],
        createdAt: 100
      }
    ]
  }
}

function makeSessionWithTerminal(
  worktreeId: string,
  tabId: string,
  leafId: string
): WorkspaceSessionState {
  const base = getDefaultWorkspaceSession()
  return {
    ...base,
    tabsByWorktree: {
      [worktreeId]: [
        {
          id: tabId,
          ptyId: null,
          worktreeId,
          title: 'Legacy Tab',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    terminalLayoutsByTabId: {
      [tabId]: {
        root: { type: 'leaf', leafId },
        activeLeafId: leafId,
        expandedLeafId: null,
        ptyIdsByLeafId: {}
      }
    },
    unifiedTabs: {
      [worktreeId]: [
        {
          id: tabId,
          entityId: tabId,
          groupId: 'g-legacy',
          worktreeId,
          contentType: 'terminal',
          label: 'Legacy Tab',
          customLabel: null,
          color: null,
          sortOrder: 0,
          isPinned: false,
          isPreview: false,
          createdAt: 1
        }
      ]
    },
    tabGroups: {
      [worktreeId]: [
        {
          id: 'g-legacy',
          worktreeId,
          activeTabId: tabId,
          tabOrder: [tabId],
          recentTabIds: [tabId]
        }
      ]
    }
  }
}

describe('PR 4: pure-client runtime:* freeze, cache exclusion, and display-only last-seen store', () => {
  const tempDirs: string[] = []
  const makeTempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-pr4-last-seen-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    ipcHandlers.clear()
    vi.useRealTimers()
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('persists last-seen debounced on structural changes only, flushes sync at quit, and marks projected entries read-only', async () => {
    vi.useFakeTimers()
    const dir = makeTempDir()
    const store = new RemoteServerLastSeenStore(200)
    store.initialize(dir)
    await store.ready()

    const ws1 = makePublishedWorkspace(WS_REMOTE, 'First Title')
    store.update(ENV_ID, { [WS_REMOTE]: ws1 })
    // Debounced: not yet written before timer elapses.
    expect(() => readFileSync(join(dir, REMOTE_SERVER_LAST_SEEN_FILE_NAME), 'utf8')).toThrow()

    // Flush sync at quit persists immediately.
    store.dispose()
    const persisted = JSON.parse(readFileSync(join(dir, REMOTE_SERVER_LAST_SEEN_FILE_NAME), 'utf8'))
    expect(Object.keys(persisted.servers)).toEqual([ENV_ID])

    // Reloading into a fresh store recovers the last-seen layouts and skips identical updates.
    const reloaded = new RemoteServerLastSeenStore(200)
    reloaded.initialize(dir)
    await reloaded.ready()
    expect(reloaded.has(ENV_ID)).toBe(true)
    const beforeSavedAt = persisted.servers[ENV_ID].savedAt
    vi.advanceTimersByTime(5_000)
    reloaded.update(ENV_ID, { [WS_REMOTE]: ws1 })
    reloaded.dispose()
    const afterNoop = JSON.parse(readFileSync(join(dir, REMOTE_SERVER_LAST_SEEN_FILE_NAME), 'utf8'))
    expect(afterNoop.servers[ENV_ID].savedAt).toBe(beforeSavedAt)

    // Projected display-only WorkspaceSessionState has terminal, editor, and browser tabs,
    // and stamps mirroredFromRuntimeSession + browserRuntimeEnvironmentId so handover never writes them back.
    const projected = projectLastSeenWorkspaceSession(ENV_ID, reloaded.get(ENV_ID)!)
    expect(projected.tabsByWorktree[WS_REMOTE]).toHaveLength(1)
    expect(projected.openFilesByWorktree?.[WS_REMOTE]).toHaveLength(1)
    expect(projected.openFilesByWorktree?.[WS_REMOTE]?.[0]?.mirroredFromRuntimeSession).toBe(true)
    expect(projected.browserTabsByWorktree?.[WS_REMOTE]).toHaveLength(1)
    const brTabId = projected.browserTabsByWorktree![WS_REMOTE]![0]!.id
    expect(
      projected.browserPagesByWorkspace?.[brTabId]?.every(
        (page) => page.browserRuntimeEnvironmentId === ENV_ID
      )
    ).toBe(true)

    // Removal drops the entry from disk.
    reloaded.remove(ENV_ID)
    reloaded.dispose()
    const afterRemove = JSON.parse(
      readFileSync(join(dir, REMOTE_SERVER_LAST_SEEN_FILE_NAME), 'utf8')
    )
    expect(afterRemove.servers[ENV_ID]).toBeUndefined()
  })

  it('handles old server -> upgraded pure-client handover -> freeze -> offline relaunch -> downgrade keeping every tab', async () => {
    const dir = makeTempDir()
    const manager = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    manager.partitions.initialize(dir)
    await manager.partitions.ready()
    const emitter: { send: ((frame: unknown) => void) | null } = { send: null }
    const detach = manager.attachTransport({
      onStatusChanged: () => () => {},
      getInitialStatuses: () => [],
      getStatus: () => null,
      subscribeLayout: async (_envId, callbacks) => {
        emitter.send = (frame) =>
          callbacks.onResponse({
            id: 'sub',
            ok: true,
            result: frame,
            _meta: { runtimeId: 'rt-new' }
          })
        return {
          close: () => {
            emitter.send = null
          }
        }
      },
      applyLayout: async () => null
    })

    // 1. Old server (no layout.remoteClient.v1): not excluded, not frozen, no last-seen.
    manager.handleStatus(makeStatusSnapshot('rt-old', [LAYOUT_INTENTS_RUNTIME_CAPABILITY]))
    expect(manager.isPartitionExcludedFromLocalCaches(HOST_ID)).toBe(false)
    expect(manager.isRuntimePartitionFrozen(HOST_ID)).toBe(false)
    expect(manager.isPureClientOrFrozen(ENV_ID)).toBe(false)
    expect(manager.partitions.readLastSeenSession(HOST_ID)).toBeNull()

    // 2. Server upgrades to layout.remoteClient.v1: immediately excluded from local caches,
    //    but NOT frozen yet so legacy runtime:* remains readable while handover migrates desktop-only tabs.
    manager.handleStatus(
      makeStatusSnapshot('rt-new', [
        LAYOUT_INTENTS_RUNTIME_CAPABILITY,
        LAYOUT_REMOTE_CLIENT_CAPABILITY
      ])
    )
    expect(manager.isPartitionExcludedFromLocalCaches(HOST_ID)).toBe(true)
    expect(manager.isRuntimePartitionFrozen(HOST_ID)).toBe(false)
    expect(manager.isPureClientOrFrozen(ENV_ID)).toBe(true)
    expect(manager.partitions.readLastSeenSession(HOST_ID)).toBeNull()

    // Live snapshot arrives (including the handed-over tabs).
    emitter.send?.({
      type: 'snapshot',
      epoch: 'ep-up',
      seq: 1,
      workspaces: [{ key: WS_REMOTE, layout: makePublishedWorkspace(WS_REMOTE, 'Upgraded Tab') }]
    })

    // 3. Handover settles -> runtime:* freezes and last-seen is persisted.
    manager.setHandoverSettled(ENV_ID, true)
    expect(manager.isRuntimePartitionFrozen(HOST_ID)).toBe(true)
    expect(manager.partitions.readLastSeenSession(HOST_ID)?.tabsByWorktree[WS_REMOTE]).toHaveLength(
      1
    )
    manager.dispose()
    detach?.()

    // 4. Offline relaunch: fresh manager loads last-seen before any server connects.
    const offline = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    offline.partitions.initialize(dir)
    await offline.partitions.ready()
    expect(offline.isRuntimePartitionFrozen(HOST_ID)).toBe(true)
    expect(offline.isPartitionExcludedFromLocalCaches(HOST_ID)).toBe(true)
    expect(offline.isPureClientOrFrozen(ENV_ID)).toBe(true)
    expect(offline.partitions.listLastSeenHostIds()).toEqual([HOST_ID])
    expect(offline.partitions.listFrozenEnvironmentIds()).toEqual([ENV_ID])
    expect(offline.partitions.readLastSeenSession(HOST_ID)?.tabsByWorktree[WS_REMOTE]).toHaveLength(
      1
    )

    // 5. Server downgrades (verified without layout.remoteClient.v1): freeze lifts, last-seen removed,
    //    local caches re-include legacy runtime:* (which stayed untouched on disk).
    const exclusionEvents: ExecutionHostId[] = []
    offline.partitions.onExclusionChanged((hostId) => exclusionEvents.push(hostId))
    offline.handleStatus(makeStatusSnapshot('rt-downgraded', [LAYOUT_INTENTS_RUNTIME_CAPABILITY]))
    expect(offline.isRuntimePartitionFrozen(HOST_ID)).toBe(false)
    expect(offline.isPartitionExcludedFromLocalCaches(HOST_ID)).toBe(false)
    expect(offline.isPureClientOrFrozen(ENV_ID)).toBe(false)
    expect(offline.partitions.readLastSeenSession(HOST_ID)).toBeNull()
    expect(exclusionEvents).toContain(HOST_ID)
    offline.dispose()
  })

  it('excludes pure-client runtime:* partitions from WorkspaceLayoutProjection and TerminalSurfaceIndex (oracle verified) and re-includes on downgrade', () => {
    const dir = makeTempDir()
    const manager = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    manager.partitions.initialize(dir)

    const sessions = new Map<ExecutionHostId, WorkspaceSessionState>([
      [LOCAL_EXECUTION_HOST_ID, makeSessionWithTerminal(WS_LOCAL, 'tab-local', LEAF_1)],
      [HOST_ID, makeSessionWithTerminal(WS_REMOTE, 'tab-remote', LEAF_2)]
    ])
    const readHosts: string[] = []
    const store = {
      getWorkspaceSession: (hostId?: string | null) => {
        const resolved = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
        readHosts.push(resolved)
        return sessions.get(resolved) ?? getDefaultWorkspaceSession()
      },
      getWorkspaceSessionHostIds: () => [...sessions.keys()],
      getAllWorkspaceSessionPartitionIds: () => [...sessions.keys()],
      getSettings: () => ({ tabAutoGenerateTitle: false }),
      getPtyBindingGeneration: () => undefined,
      getPtyBindingGenerations: () => new Map<string, number>(),
      getPtyBindingGenerationVersion: () => 0,
      getHeldLayouts: () => ({}),
      onWorkspaceSessionWritten: () => () => {},
      onWorkspaceSessionOperationEnded: () => () => {},
      onStateWritten: () => () => {}
    }
    const homeHostId = (key: string): ExecutionHostId | null =>
      key === WS_LOCAL ? LOCAL_EXECUTION_HOST_ID : key === WS_REMOTE ? HOST_ID : null
    const isExcluded = (hostId: string): boolean =>
      manager.isPartitionExcludedFromLocalCaches(hostId)

    const stream = new WorkspaceLayoutStream({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test store stub for WorkspaceLayoutStream.
      store: () => store as never,
      homeHostId,
      liveTitle: () => null,
      isExcludedPartition: isExcluded,
      paneStartFact: () => null
    })
    manager.partitions.onExclusionChanged((hostId) => stream.invalidatePartitionExclusion(hostId))

    const heldRows = new Map<string, RuntimeMobileSessionTabsSnapshot>()
    const publisher = new MainSurfacePublisher({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test store stub for MainSurfacePublisher.
      store: () => store as never,
      reads: () => stream,
      homeHostId,
      isExcludedPartition: isExcluded,
      registered: () => null,
      exited: () => false,
      paneStartFact: () => null,
      readyGraphPublisher: () => null,
      publish: () => {},
      heldRows: () => heldRows,
      replaceHeldRows: (worktreeId, next) => {
        heldRows.set(worktreeId, next)
        return true
      },
      fenceRows: (rows) => rows,
      viewOf: () => null,
      publicationEpoch: (prev) => prev ?? 'ep-1',
      worktreeInstanceId: () => undefined,
      runtimePageIds: () => new Set(),
      livePage: () => ({ url: '', title: '', certificateFailure: null }),
      keepsRuntimePage: () => false
    })

    // Initially (old server): BOTH local and runtime:* are projected, and TerminalSurfaceIndex reads HOST_ID.
    const sub = stream.subscribe(() => {})
    expect(sub.snapshot.map((entry) => entry.key).sort()).toEqual([WS_LOCAL, WS_REMOTE].sort())
    const beforeGraph = publisher.withMainSurfaces(1, { tabs: [], leaves: [] })
    expect(beforeGraph.tabs.map((t) => t.worktreeId)).toEqual([WS_LOCAL])
    expect(readHosts).toContain(HOST_ID)

    // Activate pure-client mode -> runtime:* is excluded from BOTH WorkspaceLayoutProjection and TerminalSurfaceIndex (oracle verified).
    manager.handleStatus(
      makeStatusSnapshot('rt-pure', [
        LAYOUT_INTENTS_RUNTIME_CAPABILITY,
        LAYOUT_REMOTE_CLIENT_CAPABILITY
      ])
    )
    readHosts.length = 0
    const excludedSub = stream.subscribe(() => {})
    expect(excludedSub.snapshot.map((entry) => entry.key)).toEqual([WS_LOCAL])
    const excludedGraph = publisher.withMainSurfaces(1, { tabs: [], leaves: [] })
    expect(excludedGraph.tabs.map((t) => t.worktreeId)).toEqual([WS_LOCAL])
    expect(readHosts).not.toContain(HOST_ID)

    // Subset refresh (e.g. layout.reportView) for an excluded paired-server workspace holding
    // window-graph rows must leave those rows untouched and satisfy the cache oracle.
    heldRows.set(WS_REMOTE, {
      worktree: WS_REMOTE,
      worktreeInstanceId: 'inst-remote',
      publicationEpoch: 'ep-1',
      snapshotVersion: 1,
      activeGroupId: 'grp-remote',
      activeTabId: 'tab-remote',
      activeTabType: 'terminal',
      tabs: []
    })
    expect(publisher.refreshOwnedRows([WS_REMOTE])).toBe(false)
    expect(heldRows.get(WS_REMOTE)?.activeGroupId).toBe('grp-remote')
    heldRows.delete(WS_REMOTE)

    // Downgrade -> runtime:* is immediately re-included in BOTH caches (oracle verified).
    manager.handleStatus(makeStatusSnapshot('rt-legacy', [LAYOUT_INTENTS_RUNTIME_CAPABILITY]))
    readHosts.length = 0
    const restoredSub = stream.subscribe(() => {})
    expect(restoredSub.snapshot.map((entry) => entry.key).sort()).toEqual(
      [WS_LOCAL, WS_REMOTE].sort()
    )
    const restoredGraph = publisher.withMainSurfaces(1, { tabs: [], leaves: [] })
    expect(restoredGraph.tabs.map((t) => t.worktreeId)).toEqual([WS_LOCAL])
    expect(readHosts).toContain(HOST_ID)

    sub.unsubscribe()
    excludedSub.unsubscribe()
    restoredSub.unsubscribe()
    manager.dispose()
  })

  it('fences session:set, session:patch, and session:patch-entries for frozen pure-client hosts while serving last-seen on session:get', async () => {
    const dir = makeTempDir()
    const manager = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    manager.partitions.initialize(dir)
    const emitter: { send: ((frame: unknown) => void) | null } = { send: null }
    const detach = manager.attachTransport({
      onStatusChanged: () => () => {},
      getInitialStatuses: () => [],
      getStatus: () => null,
      subscribeLayout: async (_envId, callbacks) => {
        emitter.send = (frame) =>
          callbacks.onResponse({
            id: 'sub',
            ok: true,
            result: frame,
            _meta: { runtimeId: 'rt-fence' }
          })
        return {
          close: () => {
            emitter.send = null
          }
        }
      },
      applyLayout: async () => null
    })
    manager.handleStatus(
      makeStatusSnapshot('rt-fence', [
        LAYOUT_INTENTS_RUNTIME_CAPABILITY,
        LAYOUT_REMOTE_CLIENT_CAPABILITY
      ])
    )
    emitter.send?.({
      type: 'snapshot',
      epoch: 'ep-fence',
      seq: 1,
      workspaces: [{ key: WS_REMOTE, layout: makePublishedWorkspace(WS_REMOTE, 'Fence Tab') }]
    })

    let setCalls = 0
    let patchCalls = 0
    const diskSessions = new Map<string, WorkspaceSessionState>([
      [LOCAL_EXECUTION_HOST_ID, getDefaultWorkspaceSession()]
    ])
    const store = {
      getWorkspaceSession: (hostId?: string | null) =>
        diskSessions.get(hostId ?? LOCAL_EXECUTION_HOST_ID) ?? getDefaultWorkspaceSession(),
      getWorkspaceSessionHostIds: () => [...diskSessions.keys()],
      getSshTargets: () => [],
      setWorkspaceSession: (next: WorkspaceSessionState, hostId?: string | null) => {
        setCalls += 1
        diskSessions.set(hostId ?? LOCAL_EXECUTION_HOST_ID, next)
      },
      patchWorkspaceSession: (patch: Partial<WorkspaceSessionState>, hostId?: string | null) => {
        patchCalls += 1
        const key = hostId ?? LOCAL_EXECUTION_HOST_ID
        diskSessions.set(key, {
          ...(diskSessions.get(key) ?? getDefaultWorkspaceSession()),
          ...patch
        })
      },
      getDesktopRelayVersion: () => 0,
      flushPendingOrThrowAsync: async () => {}
    }
    const runtime = {
      remoteServerLayouts: manager,
      windowOwnership: undefined
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test store/runtime stub for registerSessionHandlers.
    registerSessionHandlers(store as never, runtime as never, ipcMain)

    const fakeEvent = { sender: { id: 1, isDestroyed: () => false } }
    // Freeze via IPC channel (as renderer does after handover settles).
    await ipcHandlers.get('session:set-pure-client-frozen')!(fakeEvent, ENV_ID, true)
    expect(await ipcHandlers.get('session:list-pure-client-frozen')!(fakeEvent)).toEqual([ENV_ID])
    expect(await ipcHandlers.get('session:list-host-ids')!(fakeEvent)).toContain(HOST_ID)

    // session:get serves display-only last-seen even though runtime:<envId> is absent from diskSessions.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler returns WorkspaceSessionState.
    const read = (await ipcHandlers.get('session:get')!(
      fakeEvent,
      HOST_ID
    )) as WorkspaceSessionState
    expect(read.tabsByWorktree[WS_REMOTE]).toHaveLength(1)

    // All write channels are fenced with 0 disk writes.
    const setResult = await ipcHandlers.get('session:set')!(
      fakeEvent,
      makeSessionWithTerminal(WS_REMOTE, 'tab-x', LEAF_1),
      HOST_ID
    )
    expect(setResult).toEqual({ status: 'skipped' })
    await ipcHandlers.get('session:patch')!(fakeEvent, { activeWorktreeId: WS_REMOTE }, HOST_ID)
    const entriesResult = await ipcHandlers.get('session:patch-entries')!(
      fakeEvent,
      { fields: { activeWorktreeId: WS_REMOTE }, entries: {} },
      HOST_ID
    )
    expect(entriesResult).toEqual({ status: 'skipped' })
    expect(setCalls).toBe(0)
    expect(patchCalls).toBe(0)

    // Unfreezing (legacy/downgrade) permits writes again.
    await ipcHandlers.get('session:set-pure-client-frozen')!(fakeEvent, ENV_ID, false)
    manager.handleStatus(makeStatusSnapshot('rt-old-again', [LAYOUT_INTENTS_RUNTIME_CAPABILITY]))
    const afterUnfreeze = await ipcHandlers.get('session:patch-entries')!(
      fakeEvent,
      { fields: { activeWorktreeId: WS_REMOTE }, entries: {} },
      HOST_ID
    )
    expect(afterUnfreeze).toMatchObject({ status: 'applied' })
    expect(patchCalls).toBe(1)

    detach?.()
    manager.dispose()
  })

  it('preserves desktop-only unsaved editor drafts and local webview browser pages across restart without writing runtime:*', async () => {
    const dir = makeTempDir()
    const manager = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    manager.partitions.initialize(dir)
    await manager.partitions.ready()
    const emitter: { send: ((frame: unknown) => void) | null } = { send: null }
    const detach = manager.attachTransport({
      onStatusChanged: () => () => {},
      getInitialStatuses: () => [],
      getStatus: () => null,
      subscribeLayout: async (_envId, callbacks) => {
        emitter.send = (frame) =>
          callbacks.onResponse({
            id: 'sub',
            ok: true,
            result: frame,
            _meta: { runtimeId: 'rt-overlay' }
          })
        return {
          close: () => {
            emitter.send = null
          }
        }
      },
      applyLayout: async () => null
    })
    manager.handleStatus(
      makeStatusSnapshot('rt-overlay', [
        LAYOUT_INTENTS_RUNTIME_CAPABILITY,
        LAYOUT_REMOTE_CLIENT_CAPABILITY
      ])
    )
    emitter.send?.({
      type: 'snapshot',
      epoch: 'ep-ov',
      seq: 1,
      workspaces: [{ key: WS_REMOTE, layout: makePublishedWorkspace(WS_REMOTE, 'Overlay Tab') }]
    })
    // Pre-handover stored runtime:* holds an unsaved draft migrated once when handover settles.
    const storedWithMigratedDraft: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      openFilesByWorktree: {
        [WS_REMOTE]: [
          {
            filePath: '/srv/ws-1/README.md',
            relativePath: 'README.md',
            worktreeId: WS_REMOTE,
            language: 'markdown',
            runtimeEnvironmentId: ENV_ID,
            dirtyDraftContent: 'unsaved migrated draft text',
            lastKnownDiskSignature: 'sig-1'
          }
        ]
      }
    }
    manager.setHandoverSettled(ENV_ID, true, storedWithMigratedDraft)

    // Save navigated local webview page (browserRuntimeEnvironmentId: null) via per-window overlay patch outside profile-state.db.
    manager.partitions.applyDesktopOverlayPatch(ENV_ID, 'main', {
      browserPagesSet: {
        'br-1': [
          {
            id: 'page-1',
            workspaceId: 'br-1',
            worktreeId: WS_REMOTE,
            url: 'http://127.0.0.1:41234/echo/retained-reconnect',
            title: 'Retained Cookie Page',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 100,
            browserRuntimeEnvironmentId: null
          }
        ]
      }
    })
    manager.dispose()
    detach?.()

    // Restart: overlay file carries both the migrated draft and the local webview page without writing runtime:*.
    const restarted = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    restarted.partitions.initialize(dir)
    await restarted.partitions.ready()

    const read = restarted.partitions.readLastSeenSession(HOST_ID)
    expect(read).not.toBeNull()
    expect(read?.openFilesByWorktree?.[WS_REMOTE]?.[0]).toMatchObject({
      filePath: '/srv/ws-1/README.md',
      dirtyDraftContent: 'unsaved migrated draft text',
      lastKnownDiskSignature: 'sig-1',
      runtimeEnvironmentId: ENV_ID
    })
    expect(read?.browserPagesByWorkspace?.['br-1']?.[0]).toMatchObject({
      url: 'http://127.0.0.1:41234/echo/retained-reconnect',
      title: 'Retained Cookie Page',
      browserRuntimeEnvironmentId: null
    })
    expect(read?.browserTabsByWorktree?.[WS_REMOTE]?.[0]).toMatchObject({
      url: 'http://127.0.0.1:41234/echo/retained-reconnect'
    })
    // Live terminalHandle survives offline relaunch as a remote-runtime ptyId so the pane can reattach.
    const expectedPtyId = toRemoteRuntimePtyId('h-live-1', ENV_ID)
    expect(read?.tabsByWorktree?.[WS_REMOTE]?.[0]?.ptyId).toBe(expectedPtyId)
    const termTabId = read?.tabsByWorktree?.[WS_REMOTE]?.[0]?.id ?? ''
    expect(read?.terminalLayoutsByTabId?.[termTabId]?.ptyIdsByLeafId).toEqual({
      [LEAF_1]: expectedPtyId
    })
    restarted.dispose()
  })

  it('persists annotation-only overlay page updates through RemoteServerDesktopOverlayStore across reload', async () => {
    const dir = makeTempDir()
    const rect = { x: 0, y: 0, width: 100, height: 24 }
    const makeNote = (id: string, comment: string): BrowserPageAnnotation => ({
      id,
      browserPageId: 'page-1',
      comment,
      intent: 'fix',
      priority: 'important',
      createdAt: '2026-12-11T00:00:00.000Z',
      payload: {
        page: {
          sanitizedUrl: 'https://example.com',
          title: 'Example',
          viewportWidth: 1280,
          viewportHeight: 800,
          scrollX: 0,
          scrollY: 0,
          devicePixelRatio: 1,
          capturedAt: '2026-12-11T00:00:00.000Z'
        },
        target: {
          tagName: 'button',
          selector: 'button.save',
          textSnippet: 'Save',
          htmlSnippet: '<button class="save">Save</button>',
          attributes: {},
          accessibility: {
            role: 'button',
            accessibleName: 'Save',
            ariaLabel: null,
            ariaLabelledBy: null
          },
          rectViewport: rect,
          rectPage: rect,
          computedStyles: {
            display: 'inline-block',
            position: 'static',
            width: '100px',
            height: '24px',
            margin: '0px',
            padding: '0px',
            color: 'rgb(0, 0, 0)',
            backgroundColor: 'rgb(255, 255, 255)',
            border: '0px none',
            borderRadius: '0px',
            fontFamily: 'sans-serif',
            fontSize: '14px',
            fontWeight: '400',
            lineHeight: '20px',
            textAlign: 'left',
            zIndex: 'auto'
          }
        },
        nearbyText: [],
        ancestorPath: [],
        screenshot: null
      }
    })
    const basePage: PersistedBrowserPage = {
      id: 'page-1',
      workspaceId: 'br-1',
      worktreeId: WS_REMOTE,
      url: 'https://example.com',
      title: 'Example',
      loading: false,
      faviconUrl: null,
      canGoBack: false,
      canGoForward: false,
      loadError: null,
      createdAt: 100,
      browserRuntimeEnvironmentId: null
    }

    const store = new RemoteServerDesktopOverlayStore()
    store.initialize(dir)
    await store.ready()

    expect(store.applyPatch(ENV_ID, 'main', { browserPagesSet: { 'br-1': [basePage] } })).toBe(true)

    const note1 = makeNote('ann-1', 'first note')
    const pageWithNote1: PersistedBrowserPage = { ...basePage, annotations: [note1] }
    expect(store.applyPatch(ENV_ID, 'main', { browserPagesSet: { 'br-1': [pageWithNote1] } })).toBe(
      true
    )
    const pageWithSameNote: PersistedBrowserPage = {
      ...basePage,
      annotations: [makeNote('ann-1', 'first note')]
    }
    expect(
      store.applyPatch(ENV_ID, 'main', {
        browserPagesSet: { 'br-1': [pageWithSameNote] }
      })
    ).toBe(false)

    const note2 = makeNote('ann-1', 'updated note')
    const pageWithNote2: PersistedBrowserPage = { ...basePage, annotations: [note2] }
    expect(store.applyPatch(ENV_ID, 'main', { browserPagesSet: { 'br-1': [pageWithNote2] } })).toBe(
      true
    )
    store.dispose()

    const reloaded = new RemoteServerDesktopOverlayStore()
    reloaded.initialize(dir)
    await reloaded.ready()
    const loadedPage = reloaded.getMerged(ENV_ID)?.browserPagesByWorkspace?.['br-1']?.[0]
    expect(loadedPage && 'annotations' in loadedPage ? loadedPage.annotations : undefined).toEqual([
      note2
    ])
    reloaded.dispose()
  })

  it('flushes the desktop overlay on dispose even when last-seen quit flush fails', async () => {
    const dir = makeTempDir()
    mkdirSync(join(dir, REMOTE_SERVER_LAST_SEEN_FILE_NAME))
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const partitions = new RemoteServerPureClientPartitions()
    partitions.initialize(dir)
    await partitions.ready()

    partitions.setHandoverSettled(ENV_ID, true, {
      [WS_REMOTE]: makePublishedWorkspace(WS_REMOTE, 'Blocked LastSeen')
    })
    const draftPath = '/srv/ws-1/notes.md'
    expect(
      partitions.applyDesktopOverlayPatch(ENV_ID, 'main', {
        draftsSet: {
          [pureClientDraftTabKey(WS_REMOTE, draftPath)]: {
            filePath: draftPath,
            relativePath: 'notes.md',
            worktreeId: WS_REMOTE,
            language: 'markdown',
            runtimeEnvironmentId: ENV_ID,
            dirtyDraftContent: 'draft must survive lastSeen EISDIR'
          }
        }
      })
    ).toBe(true)

    expect(() => partitions.dispose()).not.toThrow()
    expect(warnSpy).toHaveBeenCalled()
    warnSpy.mockRestore()

    const reloaded = new RemoteServerDesktopOverlayStore()
    reloaded.initialize(dir)
    await reloaded.ready()
    expect(reloaded.getMerged(ENV_ID)?.openFilesWithDrafts?.[WS_REMOTE]?.[0]).toMatchObject({
      filePath: draftPath,
      dirtyDraftContent: 'draft must survive lastSeen EISDIR'
    })
    reloaded.dispose()
  })
})
