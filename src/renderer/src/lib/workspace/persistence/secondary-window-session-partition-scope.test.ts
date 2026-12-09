import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import {
  applyWorkspaceSessionEntriesPatch,
  storedDifferently,
  type WorkspaceSessionEntriesPatch,
  type WorkspaceSessionEntriesPatchResult
} from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import type { WindowViewRecord } from '../../../../../shared/workspace-layout/persistence/window-view-record'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import * as hostSplit from './workspace-session-host-split'
import { AcknowledgedWorkspaceSessionEntries } from './workspace-session-acknowledged-entries'
import {
  buildWorkspaceSessionHostSnapshots,
  type SessionApi
} from './workspace-session-host-persistence'
import { buildWorkspaceSessionPayload } from './workspace-session'
import { setWindowOwnershipSnapshot } from '../ownership/window-ownership-client'
import { subscribeWorkspaceSessionHostWrites } from './workspace-session-host-write-subscriber'
import { forgetWindowLayoutCopies } from './main-owned-session-saves'
import {
  ALL_HOSTS,
  RUNTIME_HOSTS,
  seedMainPartitionsFromStore,
  seedMultiPartitionFleet,
  setWindowOwnership
} from './main-owned-session-write-dedup.test-fixture'

const DEBOUNCE_MS = 150

function createSatelliteMainHarness(
  senderWindowKey: string,
  ownedByWindow: ReadonlyMap<string, string>
) {
  const partitions = new Map<ExecutionHostId, WorkspaceSessionState>()
  const hostsCalled: ExecutionHostId[] = []
  const viewsReceived: { hostId: ExecutionHostId; view: WindowViewRecord | undefined }[] = []
  const stats = {
    totalCalls: 0,
    appliedCalls: 0,
    hostsCalled,
    viewsReceived
  }
  const getPartition = (hostId: ExecutionHostId): WorkspaceSessionState => {
    let state = partitions.get(hostId)
    if (!state) {
      state = getDefaultWorkspaceSession()
      partitions.set(hostId, state)
    }
    return state
  }
  const api: SessionApi = {
    get: async (hostId) => getPartition(hostId ?? LOCAL_EXECUTION_HOST_ID),
    patch: async () => {
      throw new Error('expected patchEntries path')
    },
    patchEntries: async (
      args: WorkspaceSessionEntriesPatch,
      hostId?: ExecutionHostId,
      _relays?: unknown,
      view?: WindowViewRecord
    ): Promise<WorkspaceSessionEntriesPatchResult> => {
      const target = hostId ?? LOCAL_EXECUTION_HOST_ID
      stats.totalCalls += 1
      hostsCalled.push(target)
      viewsReceived.push({ hostId: target, view })
      const stored = getPartition(target)
      const save = applyWorkspaceSessionEntriesPatch(stored, args)
      const ownsTarget = [...ownedByWindow.entries()].some(
        ([identity, owner]) => owner === senderWindowKey && identity.startsWith(`${target}|`)
      )
      if (!ownsTarget || (Object.keys(save).length === 0 && !view)) {
        return { status: 'unchanged' }
      }
      stats.appliedCalls += 1
      const next = { ...stored, ...save }
      partitions.set(target, next)
      const differ = storedDifferently(next, args)
      return {
        status: 'applied',
        ...(differ.fields.length > 0 ? { normalizedFields: differ.fields } : {}),
        ...(Object.keys(differ.entries).length > 0 ? { normalizedEntries: differ.entries } : {})
      }
    }
  }
  return {
    api,
    partitions,
    stats,
    resetStats: () => {
      stats.totalCalls = 0
      stats.appliedCalls = 0
      hostsCalled.length = 0
      viewsReceived.length = 0
    }
  }
}

describe.skipIf(!ORCA_LAYOUT_OWNER_IS_MAIN)('secondary window session partition scoping', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    forgetWindowLayoutCopies()
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    setWindowOwnership(null)
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  })

  it('satellite window claiming only a local workspace sends 0 IPCs on unowned runtime:* updates and resumes writes after acquiring runtime ownership', async () => {
    const winKey = 'win-ws-satellite'
    const ownedLocalWt = 'repo-0::/wt-0-0'
    const rt1Host = RUNTIME_HOSTS[0]!
    const rt1Wt = 'repo-6::/wt-6-0'
    const rt2Wt = 'repo-7::/wt-7-0'
    setWindowOwnership({ windowKey: winKey, windowKind: 'workspace' })
    setWindowOwnershipSnapshot({
      claims: [
        {
          windowKey: winKey,
          claims: [
            { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: ownedLocalWt }
          ]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, ownedLocalWt)]: winKey
      }
    })
    const ownedByWindow = new Map<string, string>([
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, ownedLocalWt), winKey]
    ])
    const store = createTestStore()
    const main = createSatelliteMainHarness(winKey, ownedByWindow)
    seedMultiPartitionFleet(store, 4, new Set([ownedLocalWt, rt1Wt, rt2Wt]))
    seedMainPartitionsFromStore(store, main.partitions, ALL_HOSTS)

    const stop = subscribeWorkspaceSessionHostWrites({
      store,
      api: main.api,
      acknowledged: new AcknowledgedWorkspaceSessionEntries(),
      debounceMs: DEBOUNCE_MS
    })
    try {
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.stats.hostsCalled.every((host) => host === LOCAL_EXECUTION_HOST_ID)).toBe(true)
      main.resetStats()
      const splitSpy = vi.spyOn(hostSplit, 'splitWorkspaceSessionByHost')

      // 1. Keyed title update on paired runtime:rt-1 -> 0 IPCs and 0 host splits.
      store.getState().updateTabTitle('tab-6-0-a', 'Claude Code — Remote Working')
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.stats.totalCalls).toBe(0)
      expect(splitSpy).not.toHaveBeenCalled()

      // 2. Keyed activeTabIdByWorktree + lastVisitedAtByWorktreeId on paired runtime:rt-2 -> 0 IPCs and 0 splits.
      store.setState((s) => ({
        activeTabIdByWorktree: replaceRecordEntries<string | null>(s.activeTabIdByWorktree, [
          [rt2Wt, 'tab-7-0-b']
        ]),
        lastVisitedAtByWorktreeId: replaceRecordEntries(s.lastVisitedAtByWorktreeId, [
          [rt2Wt, 999_999]
        ])
      }))
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.stats.totalCalls).toBe(0)
      expect(splitSpy).not.toHaveBeenCalled()

      // 3. Non-view layout field update -> skipped without host split or IPC.
      store.setState((s) => ({
        defaultTerminalTabsAppliedByWorktreeId: {
          ...s.defaultTerminalTabsAppliedByWorktreeId,
          [rt1Wt]: true
        }
      }))
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.stats.totalCalls).toBe(0)
      expect(splitSpy).not.toHaveBeenCalled()

      // 4. Whole-patch structural update on paired runtime:rt-1 -> 0 IPCs to any partition.
      store.setState((s) => ({
        terminalLayoutsByTabId: {
          ...s.terminalLayoutsByTabId,
          'tab-6-0-a': {
            ...s.terminalLayoutsByTabId['tab-6-0-a']!,
            expandedLeafId: 'leaf-tab-6-0-a'
          }
        }
      }))
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.stats.totalCalls).toBe(0)

      // 5. Owned local workspace edit still writes 1 applied IPC to local with the updated view title.
      main.resetStats()
      splitSpy.mockClear()
      store.getState().updateTabTitle('tab-0-0-a', 'Claude Code — Local Owned Update')
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.stats.totalCalls).toBe(1)
      expect(main.stats.appliedCalls).toBe(1)
      expect(main.stats.hostsCalled).toEqual([LOCAL_EXECUTION_HOST_ID])
      expect(main.stats.viewsReceived[0]?.view?.terminalRows?.['tab-0-0-a']?.title).toBe(
        'Claude Code — Local Owned Update'
      )

      // 6. Quit snapshots from the satellite omit unowned runtime:* / ssh:* partitions.
      const { snapshots } = buildWorkspaceSessionHostSnapshots(
        buildWorkspaceSessionPayload(store.getState()),
        store.getState(),
        false
      )
      expect(snapshots.map((snap) => snap.hostId ?? LOCAL_EXECUTION_HOST_ID)).toEqual([
        LOCAL_EXECUTION_HOST_ID
      ])

      // 7. Acquiring ownership of a workspace on runtime:rt-1 immediately enables writes to runtime:rt-1.
      ownedByWindow.set(workspaceIdentityOf(rt1Host, rt1Wt), winKey)
      setWindowOwnershipSnapshot({
        claims: [
          {
            windowKey: winKey,
            claims: [
              { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: ownedLocalWt },
              { kind: 'workspace', hostId: rt1Host, workspaceKey: rt1Wt }
            ]
          }
        ],
        ownerByWorkspace: {
          [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, ownedLocalWt)]: winKey,
          [workspaceIdentityOf(rt1Host, rt1Wt)]: winKey
        }
      })
      main.resetStats()
      store.getState().updateTabTitle('tab-6-0-a', 'Codex — Now Owned On RT1')
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.stats.hostsCalled).toEqual([rt1Host])
      expect(main.stats.appliedCalls).toBe(1)
      expect(main.partitions.get(rt1Host)?.tabsByWorktree[rt1Wt]?.[0]?.title).toBe(
        'Codex — Now Owned On RT1'
      )
    } finally {
      stop()
    }
  })

  it('hydrated secondary window with 0 claims still skips unowned runtime:* writes (N1)', async () => {
    const winKey = 'win-empty-secondary'
    const rt1Wt = 'repo-6::/wt-6-0'
    setWindowOwnership({ windowKey: winKey, windowKind: 'workspace' })
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: true })
    const store = createTestStore()
    const main = createSatelliteMainHarness(winKey, new Map())
    seedMultiPartitionFleet(store, 2, new Set([rt1Wt]))
    seedMainPartitionsFromStore(store, main.partitions, ALL_HOSTS)

    const stop = subscribeWorkspaceSessionHostWrites({
      store,
      api: main.api,
      acknowledged: new AcknowledgedWorkspaceSessionEntries(),
      debounceMs: DEBOUNCE_MS
    })
    try {
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.stats.hostsCalled.every((host) => host === LOCAL_EXECUTION_HOST_ID)).toBe(true)
      main.resetStats()

      store.getState().updateTabTitle('tab-6-0-a', 'Remote Update Seen By Empty Secondary')
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.stats.totalCalls).toBe(0)
    } finally {
      stop()
    }
  })
})
