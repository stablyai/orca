// Perf contract (scale round 2, cluster 3):
// 1. Bumping ptyBindingGeneration on one host (e.g. local) must not trigger
//    `runtime_overlay.unindexed_scan` or re-overlay untouched remote partitions across 8 hosts.
// 2. `commitWorkspaceSessionEditOnStore` (no-op and mutating) must declare `writtenHostIds` and
//    `writtenWorkspaces` so `notifyWorkspaceSessionOperationEnded` never wipes all 8 partitions.
// Includes full-recompute oracle parity checks against `loadWorkspaceLayoutWithoutReport`.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  getDefaultPersistedState,
  getDefaultWorkspaceSession
} from '../../../../shared/orca-profiles/constants'
import {
  readLayoutFallbackCounter,
  resetLayoutFallbackCounters
} from '../../../../shared/workspace-layout/layout-fallback-counters'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import {
  bumpPtyBindingGeneration,
  ptyBindingGenerationOf,
  ptyBindingGenerationsForHost,
  ptyBindingGenerationVersion
} from '../../../persistence/loading-store/terminal-bindings/pty-binding-generations'
import {
  notifyWorkspaceSessionOperationEnded,
  notifyWorkspaceSessionWritten,
  type WorkspaceSessionOperationListener,
  type WorkspaceSessionWriteListener,
  type WrittenWorkspaceScope
} from '../../../persistence/loading-store/workspace-sessions/workspace-session-write-listeners'
import { commitWorkspaceSessionEditOnStore } from '../stop/commit-workspace-session-edit'
import { runtimeLayoutLoadContext, type ProjectionStore } from './projected-layout-partition'
import { WorkspaceLayoutProjection } from './workspace-layout-projection'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const HOST_IDS: readonly ExecutionHostId[] = [
  LOCAL_EXECUTION_HOST_ID,
  'ssh:target-1',
  'ssh:target-2',
  'ssh:target-3',
  'ssh:target-4',
  'ssh:target-5',
  'ssh:target-6',
  'ssh:target-7'
]

function makeLeafId(hostIndex: number, workspaceIndex: number): string {
  const h = hostIndex.toString(16).padStart(4, '0')
  const w = workspaceIndex.toString(16).padStart(8, '0')
  return `${w}-${h}-4000-8000-000000000000`
}

function buildHostSession(
  hostId: ExecutionHostId,
  hostIndex: number,
  count: number
): WorkspaceSessionState {
  const safeHost = hostId.replace(/[^a-zA-Z0-9_-]/g, '_')
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {},
    sleepingAgentSessionsByPaneKey: {}
  }
  for (let i = 0; i < count; i += 1) {
    const ws = `${safeHost}::/repo/wt-${i}`
    const tabId = `tab-${safeHost}-${i}`
    const leafId = makeLeafId(hostIndex, i)
    const groupId = `grp-${safeHost}-${i}`
    session.tabsByWorktree[ws] = [
      {
        id: tabId,
        ptyId: null,
        worktreeId: ws,
        title: `Terminal ${i}`,
        defaultTitle: `Terminal ${i}`,
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1_700_000_000_000 + i
      }
    ]
    session.terminalLayoutsByTabId[tabId] = {
      root: { type: 'leaf', leafId },
      activeLeafId: leafId,
      expandedLeafId: null,
      ptyIdsByLeafId: {}
    }
    session.unifiedTabs![ws] = [
      {
        id: tabId,
        entityId: tabId,
        worktreeId: ws,
        contentType: 'terminal',
        label: `Terminal ${i}`,
        customLabel: null,
        color: null,
        groupId,
        sortOrder: 0,
        createdAt: 1_700_000_000_000 + i
      }
    ]
    session.tabGroups![ws] = [
      { id: groupId, worktreeId: ws, activeTabId: tabId, tabOrder: [tabId] }
    ]
    session.tabGroupLayouts![ws] = { type: 'leaf', groupId }
    if (hostIndex === 0 && i === 0) {
      const paneKey = `${tabId}:${leafId}`
      session.sleepingAgentSessionsByPaneKey![paneKey] = {
        paneKey,
        tabId,
        worktreeId: ws,
        agent: 'claude',
        providerSession: { key: 'session_id', id: 'sess-0' },
        prompt: 'resume',
        state: 'done',
        capturedAt: 1000,
        updatedAt: 1000,
        origin: 'worktree-sleep'
      }
    }
  }
  return session
}

function buildMultiHostHarness(workspacesPerHost: number) {
  const sessions = new Map<string, WorkspaceSessionState>()
  const hostByWorktree = new Map<string, WorkspaceSessionPartitionId>()
  HOST_IDS.forEach((hostId, index) => {
    const session = buildHostSession(hostId, index, workspacesPerHost)
    sessions.set(hostId, session)
    for (const ws of Object.keys(session.tabsByWorktree)) {
      hostByWorktree.set(ws, hostId)
    }
  })
  const ptyBindingGenerations = new Map<string, number>()
  const writeListeners = new Set<WorkspaceSessionWriteListener>()
  const opListeners = new Set<WorkspaceSessionOperationListener>()
  const persistedState = getDefaultPersistedState('/tmp/orca-perf-test')
  const syncState = () => {
    persistedState.workspaceSession = sessions.get(LOCAL_EXECUTION_HOST_ID)!
    persistedState.workspaceSessionsByHostId = Object.fromEntries(
      [...sessions.entries()].filter(([id]) => id !== LOCAL_EXECUTION_HOST_ID)
    )
  }
  syncState()
  const runtime = {
    ptyBindingGenerations,
    workspaceSessionWriteListeners: writeListeners,
    workspaceSessionOperationListeners: opListeners,
    heldLayouts: new Map(),
    state: persistedState
  }

  const store: ProjectionStore = {
    getWorkspaceSession: (hostId?: string | null) =>
      sessions.get(hostId ?? LOCAL_EXECUTION_HOST_ID)!,
    getWorkspaceSessionHostIds: () => [...HOST_IDS],
    getAllWorkspaceSessionPartitionIds: () => [...HOST_IDS],
    getPtyBindingGeneration: (hostId, leafId) => ptyBindingGenerationOf(runtime, hostId, leafId),
    getPtyBindingGenerations: (hostId) => ptyBindingGenerationsForHost(runtime, hostId),
    getPtyBindingGenerationVersion: (hostId) => ptyBindingGenerationVersion(runtime, hostId),
    getHeldLayouts: () => undefined
  }

  const projection = new WorkspaceLayoutProjection({
    store: () => store,
    homeHostId: (key) => hostByWorktree.get(key) ?? null
  })
  writeListeners.add((hostId, workspaces, refs) => projection.invalidate(hostId, workspaces, refs))

  return {
    sessions,
    runtime,
    store,
    projection,
    setSession(
      hostId: WorkspaceSessionPartitionId,
      next: WorkspaceSessionState,
      written?: WrittenWorkspaceScope
    ) {
      sessions.set(hostId, next)
      syncState()
      notifyWorkspaceSessionWritten(runtime, undefined, hostId, written?.workspaces, written?.refs)
    }
  }
}

describe('runtime overlay per-host binding generations and scoped session edit contract', () => {
  beforeEach(() => {
    resetLayoutFallbackCounters()
  })

  it('incurs 0 runtime_overlay.unindexed_scan across 8 hosts when bumping binding generations on one host and matches full recompute oracle', () => {
    const h = buildMultiHostHarness(60)
    h.projection.projectChanged(true)
    const remoteLoadedBefore = HOST_IDS.slice(1).map((hostId) => h.projection.loaded(hostId, true))

    resetLayoutFallbackCounters()

    // Simulate 10 PTY binding generation bumps on local (like splitPane / workspace-switch spawns).
    for (let i = 0; i < 10; i += 1) {
      bumpPtyBindingGeneration(h.runtime, LOCAL_EXECUTION_HOST_ID, makeLeafId(0, i))
      h.projection.projectChanged(true)
    }

    // Before fix: 10 * 7 remote hosts = 70 runtime_overlay.unindexed_scan fallbacks.
    expect(readLayoutFallbackCounter('runtime_overlay.unindexed_scan')).toBe(0)
    expect(readLayoutFallbackCounter('projection.partition_whole_refresh')).toBe(0)
    expect(readLayoutFallbackCounter('projection.full_route')).toBe(0)

    // Untouched remote partitions keep identical cached loaded objects (0 wasted overlay builds).
    HOST_IDS.slice(1).forEach((hostId, idx) => {
      expect(h.projection.loaded(hostId, true)).toBe(remoteLoadedBefore[idx])
    })

    // Bumping a remote host updates only that host and still incurs 0 unindexed scans.
    bumpPtyBindingGeneration(h.runtime, 'ssh:target-2', makeLeafId(2, 3))
    h.projection.projectChanged(true)
    expect(readLayoutFallbackCounter('runtime_overlay.unindexed_scan')).toBe(0)

    // Host reconnect replacing the partition session while generations persist stays exact.
    h.setSession('ssh:target-2', structuredClone(h.sessions.get('ssh:target-2')!))
    h.projection.projectChanged(true)

    // Full-recompute oracle: every host's overlaid layout matches a fresh whole load.
    for (const hostId of HOST_IDS) {
      const cached = h.projection.loaded(hostId, true)
      const oracle = loadWorkspaceLayoutWithoutReport(
        hostId,
        h.sessions.get(hostId)!,
        runtimeLayoutLoadContext(h.store, hostId)
      )
      expect(cached?.layout.workspaces).toEqual(oracle.layout.workspaces)
      expect(cached?.desktopView).toEqual(oracle.desktopView)
      expect(cached?.facts.terminalRows).toEqual(oracle.facts.terminalRows)
      expect(cached?.facts.tabLabels).toEqual(oracle.facts.tabLabels)
    }
  })

  it('keeps commitWorkspaceSessionEditOnStore scoped on no-op, empty-patch, and mutating edits without wiping all 8 partitions', async () => {
    const h = buildMultiHostHarness(40)
    h.projection.projectChanged(true)
    resetLayoutFallbackCounters()

    const observedResults: {
      writtenHostIds: readonly WorkspaceSessionPartitionId[] | null
      persist: boolean | 'if-dirty' | undefined
    }[] = []
    let writePatchCalls = 0
    let writeFullCalls = 0
    const ports = {
      read: (hostId: WorkspaceSessionPartitionId) => h.sessions.get(hostId)!,
      writeFull: (next: WorkspaceSessionState, hostId: WorkspaceSessionPartitionId) => {
        writeFullCalls += 1
        h.setSession(hostId, next)
      },
      writePatch: (
        patch: Partial<WorkspaceSessionState>,
        hostId: WorkspaceSessionPartitionId,
        written?: WrittenWorkspaceScope
      ) => {
        writePatchCalls += 1
        h.setSession(hostId, { ...h.sessions.get(hostId)!, ...patch }, written)
      },
      runDurableMutation: async <T>(
        mutate: () => {
          value: T
          persist?: boolean | 'if-dirty'
          writtenHostIds?: readonly WorkspaceSessionPartitionId[]
          writtenWorkspaces?: ReadonlyMap<WorkspaceSessionPartitionId, ReadonlySet<string>>
        }
      ): Promise<T> => {
        const result = mutate()
        const hostIds = result.writtenHostIds ?? null
        observedResults.push({ writtenHostIds: hostIds, persist: result.persist })
        notifyWorkspaceSessionOperationEnded(h.runtime, hostIds, result.writtenWorkspaces)
        return result.value
      }
    }

    // 1. No-op edit (returns null) must report writtenHostIds=[] and trigger 0 partition reloads.
    await commitWorkspaceSessionEditOnStore(
      () => ports,
      LOCAL_EXECUTION_HOST_ID,
      () => null
    )
    h.projection.projectChanged(true)

    expect(observedResults[0]).toEqual({ writtenHostIds: [], persist: false })
    expect(writePatchCalls).toBe(0)
    expect(writeFullCalls).toBe(0)
    expect(readLayoutFallbackCounter('projection.partition_whole_refresh')).toBe(0)
    expect(readLayoutFallbackCounter('projection.full_route')).toBe(0)

    // 2. Empty-patch edit (returns new object with identical top-level refs) must skip writePatch/writeFull and fence via 'if-dirty'.
    await commitWorkspaceSessionEditOnStore(
      () => ports,
      LOCAL_EXECUTION_HOST_ID,
      (session) => ({ ...session })
    )
    h.projection.projectChanged(true)

    expect(observedResults[1]).toEqual({ writtenHostIds: [], persist: 'if-dirty' })
    expect(writePatchCalls).toBe(0)
    expect(writeFullCalls).toBe(0)
    expect(readLayoutFallbackCounter('projection.partition_whole_refresh')).toBe(0)
    expect(readLayoutFallbackCounter('projection.full_route')).toBe(0)

    // 3. Mutating edit to one sleeping record delivers scoped patch once and avoids a second unscoped fan-out.
    const paneKey = `tab-local-0:${makeLeafId(0, 0)}`
    await commitWorkspaceSessionEditOnStore(
      () => ports,
      LOCAL_EXECUTION_HOST_ID,
      (session) => {
        const current = session.sleepingAgentSessionsByPaneKey?.[paneKey]
        if (!current) {
          return null
        }
        return {
          ...session,
          sleepingAgentSessionsByPaneKey: {
            ...session.sleepingAgentSessionsByPaneKey,
            [paneKey]: { ...current, origin: 'live' as const }
          }
        }
      }
    )
    h.projection.projectChanged(true)

    expect(writePatchCalls).toBe(1)
    expect(writeFullCalls).toBe(0)
    expect(observedResults[2]?.writtenHostIds).toEqual([])
    expect(readLayoutFallbackCounter('projection.partition_whole_refresh')).toBe(0)
    expect(readLayoutFallbackCounter('projection.full_route')).toBe(0)
    expect(readLayoutFallbackCounter('runtime_overlay.unindexed_scan')).toBe(0)

    // Full-recompute oracle check across all 8 partitions.
    for (const hostId of HOST_IDS) {
      const cached = h.projection.loaded(hostId, true)
      const oracle = loadWorkspaceLayoutWithoutReport(
        hostId,
        h.sessions.get(hostId)!,
        runtimeLayoutLoadContext(h.store, hostId)
      )
      expect(cached?.layout.workspaces).toEqual(oracle.layout.workspaces)
      expect(cached?.desktopView).toEqual(oracle.desktopView)
      expect(cached?.facts.terminalRows).toEqual(oracle.facts.terminalRows)
      expect(cached?.facts.tabLabels).toEqual(oracle.facts.tabLabels)
    }
  })
})
