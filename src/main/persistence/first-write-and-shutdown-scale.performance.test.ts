// Perf contract (scale-audit round 2, cluster 2):
// 1) First-write windowViewPatchForMain + fenceWindowViewRecordByWorkspace with a warm saved-partition
//    cache must narrow >512-workspace records in-place with zero whole-partition loads/fallbacks and
//    exact oracle parity (including unkept entries).
// 2) First-write workspace-claim removals on still-held workspaces and legacy activeGroupIdByWorktree
//    backfills (without orphan browsers) must stay scoped and avoid saved_partition.whole_load.
// 3) Shutdown fencing must preserve foreign optional maps when omitted by a secondary window, and
//    unchanged shutdown stages must short-circuit with zero partition/ref full scans.
// 4) First-hydration recentTabIds normalization stays lazy on main-owned builds while preserving MRU.
// 5) Shutdown reconnect facts skip unbound pane trees and non-promotable cross-partition scans, and
//    WindowOwnership exposes quit-freeze state to suppress teardown headless-graph rebuilds.

import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../shared/orca-profiles/constants'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../shared/window-ownership/window-claims'
import {
  resetLayoutFallbackCounters,
  snapshotLayoutFallbackCounters
} from '../../shared/workspace-layout/layout-fallback-counters'
import { toAppSshPtyId } from '../../shared/remote-runtime/ssh/ssh-pty-id'
import {
  unkeptViewRecordEntries,
  windowViewRecordOf,
  withWindowViewRecord,
  type WindowViewRecord
} from '../../shared/workspace-layout/persistence/window-view-record'
import {
  isLayoutSessionField,
  withoutLayoutSessionFields
} from '../../shared/workspace-layout/persistence/workspace-layout-beside'
import { loadWorkspaceLayoutWithoutReport } from '../../shared/workspace-layout/persistence/workspace-layout-load'
import type * as WorkspaceLoad from '../../shared/workspace-layout/persistence/workspace-layout-load-workspace'
import { nameBasedLoadContext } from '../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { patchStoredSession } from '../../shared/workspace-layout/persistence/workspace-layout-record-patch'
import { saveWorkspaceLayout } from '../../shared/workspace-layout/persistence/workspace-layout-save'
import type { WorkspaceSessionState } from '../../shared/workspace-session/workspace-session-state-types'
import { stagedSessionForMain } from '../core-desktop/renderer-shutdown-main-stage'
import type * as OracleGate from '../runtime/terminal/surface/layout-cache-oracle-gate'
import { readSavedPartition } from '../runtime/terminal/surface/saved-partition-layout-cache'
import { deriveShutdownReconnectFacts } from '../runtime/terminal/recovery/shutdown-reconnect-facts'
import {
  fenceWindowViewRecordByWorkspace,
  type WorkspaceOwnerLookup
} from '../runtime/window-ownership/window-view-record-fence'
import { fenceWindowSessionStateSave } from '../runtime/window-ownership/window-view-save-fence'
import { WindowOwnershipService } from '../runtime/window-ownership/window-ownership'
import { partitionHoldsWorktree } from '../runtime/workspaces/session-hosts/twin-repo-session-host'
import { windowViewPatchForMain } from './window-save-view'
import { windowWrittenWorkspaces } from './window-session-written-workspaces'

const work = vi.hoisted(() => ({ loads: 0, oracleEnabled: true }))

vi.mock('../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

vi.mock('../runtime/terminal/surface/layout-cache-oracle-gate', async (importOriginal) => {
  const actual = await importOriginal<typeof OracleGate>()
  return {
    ...actual,
    isMainLayoutCacheOracleEnabled: () => work.oracleEnabled
  }
})

vi.mock(
  '../../shared/workspace-layout/persistence/workspace-layout-load-workspace',
  async (importOriginal) => {
    const actual = await importOriginal<typeof WorkspaceLoad>()
    return {
      ...actual,
      loadWorkspace: (...args: Parameters<typeof actual.loadWorkspace>) => {
        work.loads++
        return actual.loadWorkspace(...args)
      }
    }
  }
)

const key = (n: number): string => `repo-1::/fleet/w${n}`
const leaf = (n: number): string => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`

function fleet(workspaces: number): WorkspaceSessionState {
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {},
    activeGroupIdByWorktree: {},
    activeBrowserTabIdByWorktree: {}
  }
  for (let n = 0; n < workspaces; n++) {
    const wt = key(n)
    const tabId = `t${n}`
    const groupId = `g${n}`
    session.tabsByWorktree[wt] = [
      {
        id: tabId,
        ptyId: null,
        worktreeId: wt,
        title: `Terminal ${n}`,
        defaultTitle: `Terminal ${n}`,
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    session.terminalLayoutsByTabId[tabId] = {
      root: { type: 'leaf', leafId: leaf(n) },
      activeLeafId: leaf(n),
      expandedLeafId: null
    }
    session.unifiedTabs![wt] = [
      {
        id: tabId,
        entityId: tabId,
        worktreeId: wt,
        contentType: 'terminal',
        label: `Terminal ${n}`,
        customLabel: null,
        color: null,
        groupId,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    session.tabGroups![wt] = [
      {
        id: groupId,
        worktreeId: wt,
        activeTabId: tabId,
        tabOrder: [tabId],
        recentTabIds: [tabId]
      }
    ]
    session.tabGroupLayouts![wt] = { type: 'leaf', groupId }
    session.activeGroupIdByWorktree![wt] = groupId
    if (n < 280) {
      session.activeBrowserTabIdByWorktree![wt] = `stale-browser-${n}`
    }
  }
  return session
}

function fullPatchReference(
  stored: WorkspaceSessionState,
  record: WindowViewRecord
): {
  patch: ReturnType<typeof windowViewPatchForMain>['patch']
  unkept: ReturnType<typeof unkeptViewRecordEntries>
} {
  const loaded = loadWorkspaceLayoutWithoutReport(
    LOCAL_EXECUTION_HOST_ID,
    stored,
    nameBasedLoadContext()
  )
  const merged = withWindowViewRecord(loaded, record, stored)
  const saved = saveWorkspaceLayout(merged)
  const before = saveWorkspaceLayout(loaded)
  const touched = new Map<string, Set<string>>()
  const next = patchStoredSession(stored, before, saved, touched)
  const unkept = unkeptViewRecordEntries(
    record,
    windowViewRecordOf(LOCAL_EXECUTION_HOST_ID, saved, null)
  )
  const nextFields: Readonly<Record<string, unknown>> = next
  const patch: Record<string, unknown> = { ...withoutLayoutSessionFields({}) }
  for (const field of touched.keys()) {
    if (isLayoutSessionField(field)) {
      patch[field] = nextFields[field]
    }
  }
  return { patch, unkept }
}

describe('Cluster 2 first-write and shutdown scale perf contracts', () => {
  it('narrows >512-workspace first-write patch and fence using warm saved-partition cache with zero whole loads', () => {
    const N = 800
    const stored = fleet(N)
    const owner = {}
    // Warm the shared saved-partition cache (as startup projection does).
    readSavedPartition(LOCAL_EXECUTION_HOST_ID, stored, owner)

    const fullRecord = windowViewRecordOf(LOCAL_EXECUTION_HOST_ID, stored, null)
    // Touch 2 owned workspaces + 1 foreign workspace + 1 unkept stale group entry.
    const dirtyRecord: WindowViewRecord = {
      ...fullRecord,
      groups: {
        ...fullRecord.groups,
        [key(5)]: {
          g5: { activeTabId: 't5', recentTabIds: ['t5'] },
          staleGroup: { activeTabId: 'missing' }
        },
        [key(200)]: { g200: { activeTabId: 't200', recentTabIds: ['t200'] } }
      },
      panes: {
        ...fullRecord.panes,
        t5: { activeLeafId: leaf(5), expandedLeafId: leaf(5) }
      },
      scrollback: {
        ...fullRecord.scrollback,
        [leaf(5)]: { buffer: 'hello' }
      }
    }

    const foreignIds = new Set([
      workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, key(798)),
      workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, key(799))
    ])
    const owners: WorkspaceOwnerLookup = (workspace: WorkspaceIdentity) =>
      foreignIds.has(workspace) ? 'window-2' : MAIN_WINDOW_KEY

    // 1a. Unchanged 800-workspace first write (idle-minute case): 0 loads, 0 whole-partition fallbacks, 0 ref scans.
    work.loads = 0
    work.oracleEnabled = false
    resetLayoutFallbackCounters()
    const cleanFenced = fenceWindowViewRecordByWorkspace(
      stored,
      fullRecord,
      LOCAL_EXECUTION_HOST_ID,
      MAIN_WINDOW_KEY,
      owners,
      true,
      owner
    )
    const cleanPatched = windowViewPatchForMain(
      stored,
      {},
      LOCAL_EXECUTION_HOST_ID,
      cleanFenced,
      undefined,
      owner
    )
    const cleanCounters = snapshotLayoutFallbackCounters()
    expect(cleanCounters['window_view_save.whole_partition_load']).toBe(0)
    expect(cleanCounters['window_view_fence.partition_ids_whole_load']).toBe(0)
    expect(cleanCounters['session_refs_cache.full_scan']).toBe(0)
    expect(work.loads).toBe(0)
    expect(cleanPatched.patch).toEqual({})

    // 1b. Dirty 800-workspace first write (2 changed workspaces + 1 unkept stale group): only 2 workspaces loaded.
    work.loads = 0
    resetLayoutFallbackCounters()
    const fenced = fenceWindowViewRecordByWorkspace(
      stored,
      dirtyRecord,
      LOCAL_EXECUTION_HOST_ID,
      MAIN_WINDOW_KEY,
      owners,
      true,
      owner
    )
    const patched = windowViewPatchForMain(
      stored,
      {},
      LOCAL_EXECUTION_HOST_ID,
      fenced,
      undefined,
      owner
    )

    const counters = snapshotLayoutFallbackCounters()
    expect(counters['window_view_save.whole_partition_load']).toBe(0)
    expect(counters['window_view_fence.partition_ids_whole_load']).toBe(0)
    // Only the 2 changed workspaces are loaded; never the full 800-workspace fleet.
    expect(work.loads).toBeLessThanOrEqual(8)

    // Oracle check: built-in oracle + direct full-partition reference match exactly (including unkept).
    work.oracleEnabled = true
    expect(() =>
      windowViewPatchForMain(stored, {}, LOCAL_EXECUTION_HOST_ID, fenced, undefined, owner)
    ).not.toThrow()
    work.oracleEnabled = false
    expect(fenced).toBeDefined()
    if (!fenced) {
      throw new Error('Expected fenced view record')
    }
    const ref = fullPatchReference(stored, fenced)
    expect(patched.patch).toEqual(ref.patch)
    expect(patched.unkept).toEqual(ref.unkept)
    expect(patched.unkept?.tabGroups).toContain(key(5))
  })

  it('keeps mass workspace-claim removals and non-orphan activeGroupIdByWorktree backfills out of whole loads', () => {
    const N = 400
    const stored = fleet(N)
    const owner = {}
    readSavedPartition(LOCAL_EXECUTION_HOST_ID, stored, owner)

    // 1. Removing 280 stale activeBrowserTabIdByWorktree keys on still-held workspaces changes zero partition claims.
    const claimClearPatch = { activeBrowserTabIdByWorktree: {} }
    const writtenAfterClaimClear = windowWrittenWorkspaces(
      stored,
      claimClearPatch,
      new Map(),
      undefined
    )
    expect(writtenAfterClaimClear?.workspaces.size).toBe(0)
    for (let n = 0; n < 280; n++) {
      expect(partitionHoldsWorktree(stored, key(n))).toBe(
        partitionHoldsWorktree({ ...stored, ...claimClearPatch }, key(n))
      )
    }

    // Adding a claim for an unheld workspace MUST still report it.
    const unheldKey = key(9999)
    const claimAddPatch = {
      activeBrowserTabIdByWorktree: {
        ...stored.activeBrowserTabIdByWorktree,
        [unheldKey]: 'b-new'
      }
    }
    const writtenAfterClaimAdd = windowWrittenWorkspaces(
      stored,
      claimAddPatch,
      new Map(),
      undefined
    )
    expect(writtenAfterClaimAdd?.workspaces).toEqual(new Set([unheldKey]))
    expect(partitionHoldsWorktree(stored, unheldKey)).toBe(false)
    expect(partitionHoldsWorktree({ ...stored, ...claimAddPatch }, unheldKey)).toBe(true)

    // 2. Backfilling 200 activeGroupIdByWorktree keys (no orphan browsers) refreshes desktopView with 0 whole loads.
    const withoutGroups: WorkspaceSessionState = { ...stored, activeGroupIdByWorktree: {} }
    const owner2 = {}
    readSavedPartition(LOCAL_EXECUTION_HOST_ID, withoutGroups, owner2)

    const backfilledGroups: Record<string, string> = {}
    const written200 = new Set<string>()
    for (let n = 0; n < 200; n++) {
      backfilledGroups[key(n)] = `g${n}`
      written200.add(key(n))
    }
    const nextWithGroups: WorkspaceSessionState = {
      ...withoutGroups,
      activeGroupIdByWorktree: backfilledGroups
    }

    work.loads = 0
    work.oracleEnabled = true
    resetLayoutFallbackCounters()
    const reloaded = readSavedPartition(LOCAL_EXECUTION_HOST_ID, nextWithGroups, owner2, {
      expectedPreviousSession: withoutGroups,
      written: written200
    })

    expect(reloaded.source).toBe('incremental-reload')
    expect(work.loads).toBe(0)
    expect(snapshotLayoutFallbackCounters()['saved_partition.whole_load']).toBe(0)
    expect(reloaded.changedKeys?.length).toBe(200)
    expect(reloaded.load.loaded.desktopView.activeGroupIdByWorktree).toEqual(backfilledGroups)
    // Exact parity against a fresh full load.
    const expectedFull = loadWorkspaceLayoutWithoutReport(
      LOCAL_EXECUTION_HOST_ID,
      nextWithGroups,
      nameBasedLoadContext()
    )
    expect(reloaded.load.loaded.desktopView.activeGroupIdByWorktree).toEqual(
      expectedFull.desktopView.activeGroupIdByWorktree
    )

    // When a workspace has an orphan browser tab, changing its activeGroupIdByWorktree MUST reload that workspace.
    const orphanKey = key(0)
    const orphanSessionBase: WorkspaceSessionState = {
      ...nextWithGroups,
      tabGroups: {
        ...nextWithGroups.tabGroups,
        [orphanKey]: [
          { id: 'g0', worktreeId: orphanKey, activeTabId: 't0', tabOrder: ['t0'] },
          { id: 'g0-b', worktreeId: orphanKey, activeTabId: 't0-b', tabOrder: ['t0-b'] }
        ]
      },
      unifiedTabs: {
        ...nextWithGroups.unifiedTabs,
        [orphanKey]: [
          ...nextWithGroups.unifiedTabs![orphanKey]!,
          {
            id: 't0-b',
            entityId: 't0-b',
            worktreeId: orphanKey,
            contentType: 'editor',
            label: 'b.ts',
            customLabel: null,
            color: null,
            groupId: 'g0-b',
            sortOrder: 0,
            createdAt: 2
          }
        ]
      },
      browserTabsByWorktree: {
        [orphanKey]: [
          {
            id: 'orphan-b1',
            worktreeId: orphanKey,
            url: 'https://example.com',
            title: 'Orphan',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 3,
            activePageId: null,
            pageIds: []
          }
        ]
      },
      activeGroupIdByWorktree: { ...nextWithGroups.activeGroupIdByWorktree, [orphanKey]: 'g0' }
    }
    const owner3 = {}
    readSavedPartition(LOCAL_EXECUTION_HOST_ID, orphanSessionBase, owner3)
    const orphanSessionMoved: WorkspaceSessionState = {
      ...orphanSessionBase,
      activeGroupIdByWorktree: { ...orphanSessionBase.activeGroupIdByWorktree, [orphanKey]: 'g0-b' }
    }
    work.loads = 0
    const orphanReloaded = readSavedPartition(LOCAL_EXECUTION_HOST_ID, orphanSessionMoved, owner3)
    expect(orphanReloaded.source).toBe('incremental-reload')
    expect(work.loads).toBe(1)
    const expectedOrphan = loadWorkspaceLayoutWithoutReport(
      LOCAL_EXECUTION_HOST_ID,
      orphanSessionMoved,
      nameBasedLoadContext()
    )
    expect(orphanReloaded.load.loaded.layout.workspaces[orphanKey]).toEqual(
      expectedOrphan.layout.workspaces[orphanKey]
    )
  })

  it('preserves foreign optional maps on secondary-window shutdown saves and skips unchanged shutdown stages', () => {
    const N = 300
    const stored = fleet(N)
    const owner = {}
    readSavedPartition(LOCAL_EXECUTION_HOST_ID, stored, owner)

    // Secondary window owns 0 workspaces in this partition and omits activeGroupIdByWorktree/activeFileIdByWorktree.
    const owners: WorkspaceOwnerLookup = () => MAIN_WINDOW_KEY
    const secondaryIncoming: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: {},
      terminalLayoutsByTabId: {}
    }
    const fencedSession = fenceWindowSessionStateSave(
      stored,
      secondaryIncoming,
      LOCAL_EXECUTION_HOST_ID,
      'window-2',
      owners
    )
    expect(fencedSession.state.activeGroupIdByWorktree).toBe(stored.activeGroupIdByWorktree)
    expect(fencedSession.state.activeBrowserTabIdByWorktree).toBe(
      stored.activeBrowserTabIdByWorktree
    )

    // Unchanged shutdown stage with an empty fenced WindowViewRecord triggers zero loads/full scans.
    const fakeStore = { getWorkspaceSession: () => stored }
    // Warm cache using fakeStore as owner.
    readSavedPartition(LOCAL_EXECUTION_HOST_ID, stored, fakeStore)

    work.loads = 0
    resetLayoutFallbackCounters()
    const emptyView: WindowViewRecord = {
      workspaces: [],
      groups: {},
      lastFocusedAt: {},
      panes: {},
      editorDrafts: {},
      scrollback: {}
    }
    const staged = stagedSessionForMain(
      fakeStore,
      fencedSession.state,
      LOCAL_EXECUTION_HOST_ID,
      emptyView,
      () => [],
      undefined
    )
    const counters = snapshotLayoutFallbackCounters()
    expect(staged.unchanged).toBe(true)
    expect(staged.session).toBe(stored)
    expect(work.loads).toBe(0)
    expect(counters['saved_partition.whole_load'] ?? 0).toBe(0)
    expect(counters['session_refs_cache.full_scan'] ?? 0).toBe(0)
  })

  it('skips cross-partition scans in deriveShutdownReconnectFacts when no SSH target is promotable and exposes quit-freeze state', () => {
    const stored = fleet(500)
    const otherPartitions = vi.fn(() => [fleet(100)])

    const steady = deriveShutdownReconnectFacts(stored, {
      isLiveLocalPty: () => false,
      isKnownExited: () => false,
      sshStatusByTargetId: new Map([
        ['ssh-1', 'connected'],
        ['ssh-2', 'disconnected']
      ]),
      otherPartitions
    })
    expect(otherPartitions).not.toHaveBeenCalled()
    expect(steady.activeConnectionIdsAtShutdown).toEqual(['ssh-1'])
    expect(steady.activeWorktreeIdsOnShutdown).toEqual([])

    const otherWithRelay = fleet(2)
    otherWithRelay.tabsByWorktree[key(0)]![0]!.ptyId = toAppSshPtyId('ssh-3', 'sess-1')
    const promoting = deriveShutdownReconnectFacts(stored, {
      isLiveLocalPty: () => false,
      isKnownExited: () => false,
      sshStatusByTargetId: new Map([['ssh-3', 'reconnecting']]),
      otherPartitions: () => [otherWithRelay]
    })
    expect(promoting.activeConnectionIdsAtShutdown).toEqual(['ssh-3'])

    const ownership = new WindowOwnershipService()
    expect(ownership.isFrozenForQuit()).toBe(false)
    ownership.freezeForQuit()
    expect(ownership.isFrozenForQuit()).toBe(true)
    expect(ownership.ownerOf(workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, key(0)))).toBe(
      MAIN_WINDOW_KEY
    )
  })
})
