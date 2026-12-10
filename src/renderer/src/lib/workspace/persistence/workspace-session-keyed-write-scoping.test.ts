import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import {
  linkRecordWrite,
  recordDraft,
  replaceRecordEntries,
  replaceTabBuckets,
  tabBucketDraft
} from '@/store/record-transitions/keyed-record-transitions'
import type { TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY } from '../../../../../shared/window-ownership/window-claims'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  readLayoutFallbackCounter,
  resetLayoutFallbackCounters
} from '../../../../../shared/workspace-layout/layout-fallback-counters'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import type { TerminalLayoutSnapshot } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { AcknowledgedWorkspaceSessionEntries } from './workspace-session-acknowledged-entries'
import { forgetWindowLayoutCopies } from './main-owned-session-saves'
import { setWindowOwnership } from './main-owned-session-write-dedup.test-fixture'
import { subscribeWorkspaceSessionHostWrites } from './workspace-session-host-write-subscriber'
import {
  makeSleepingRecord,
  seedMultiHostStore
} from './workspace-session-keyed-write-scoping.test-fixture'
import { createPartitionSimulator } from './workspace-session-partition-simulator.test-fixture'

const DEBOUNCE_MS = 150

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)('renderer keyed-write scoping (Fix 3A + 3.2)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('window', {
      api: { worktrees: { updateMeta: vi.fn(async () => {}) } }
    })
    setWindowOwnership({ windowKey: MAIN_WINDOW_KEY, windowKind: 'main' })
    forgetWindowLayoutCopies()
    resetLayoutFallbackCounters()
  })

  afterEach(() => {
    forgetWindowLayoutCopies()
    setWindowOwnership(null)
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('keeps mixed tab create, split, reorder, close (with deletions), and workspace-switch batches at 0 whole_host_split and 0 keyed_write_declined', async () => {
    const prevOracle = process.env[LAYOUT_CACHE_ORACLE_ENV]
    process.env[LAYOUT_CACHE_ORACLE_ENV] = '1'
    try {
      const store = createTestStore()
      const hosts = seedMultiHostStore(store)
      const localWt0 = hosts[0]!.worktreeIds[0]!
      const localWt1 = hosts[0]!.worktreeIds[1]!
      const sim = createPartitionSimulator()
      const acknowledged = new AcknowledgedWorkspaceSessionEntries()
      let flushNow: () => Promise<void> = async () => {}

      const unsub = subscribeWorkspaceSessionHostWrites({
        store,
        api: sim.api,
        acknowledged,
        debounceMs: DEBOUNCE_MS,
        onReady: (controls) => {
          flushNow = controls.flushNow
        }
      })

      try {
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()
        resetLayoutFallbackCounters()

        // 1. Mixed create + split + PTY bind + selection batch (the tab-lifecycle create/split batch)
        const newTabId = 'tab-created-1'
        const leaf1 = '11111111-1111-4111-8111-111111111111'
        const leaf2 = '22222222-2222-4222-8222-222222222222'
        store.setState((s) => {
          const prevTabs = s.tabsByWorktree[localWt0] ?? []
          const prevUnified = s.unifiedTabsByWorktree[localWt0] ?? []
          const grp = s.groupsByWorktree[localWt0]![0]!
          return {
            activeTabId: newTabId,
            activeTabIdByWorktree: linkRecordWrite(
              { ...s.activeTabIdByWorktree, [localWt0]: newTabId },
              s.activeTabIdByWorktree,
              [localWt0]
            ),
            tabsByWorktree: replaceTabBuckets(s.tabsByWorktree, [
              [
                localWt0,
                [...prevTabs, makeTab({ id: newTabId, worktreeId: localWt0, ptyId: 'pty-new-1' })]
              ]
            ]),
            unifiedTabsByWorktree: replaceTabBuckets(s.unifiedTabsByWorktree, [
              [
                localWt0,
                [
                  ...prevUnified,
                  makeUnifiedTab({
                    id: newTabId,
                    entityId: newTabId,
                    worktreeId: localWt0,
                    groupId: grp.id,
                    lastFocusedAt: 1_700_000_010_000
                  })
                ]
              ]
            ]),
            groupsByWorktree: replaceRecordEntries<TabGroup[]>(s.groupsByWorktree, [
              [
                localWt0,
                [
                  {
                    ...grp,
                    tabOrder: [...grp.tabOrder, newTabId],
                    activeTabId: newTabId,
                    recentTabIds: [newTabId, ...(grp.recentTabIds ?? [])]
                  }
                ]
              ]
            ]),
            terminalLayoutsByTabId: replaceRecordEntries<TerminalLayoutSnapshot>(
              s.terminalLayoutsByTabId,
              [
                [
                  newTabId,
                  {
                    root: {
                      type: 'split',
                      direction: 'vertical',
                      ratio: 0.5,
                      first: { type: 'leaf', leafId: leaf1 },
                      second: { type: 'leaf', leafId: leaf2 }
                    },
                    activeLeafId: leaf2,
                    expandedLeafId: null,
                    ptyIdsByLeafId: { [leaf1]: 'pty-new-1', [leaf2]: 'pty-new-2' }
                  }
                ]
              ]
            ),
            ptyIdsByTabId: replaceRecordEntries(s.ptyIdsByTabId, [
              [newTabId, ['pty-new-1', 'pty-new-2']]
            ]),
            lastKnownRelayPtyIdByTabId: replaceRecordEntries(s.lastKnownRelayPtyIdByTabId, [
              [newTabId, 'pty-new-1']
            ])
          }
        })
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()

        // 2. Reorder + close tab batch (deletes from terminalLayoutsByTabId, ptyIdsByTabId, lastKnownRelayPtyIdByTabId)
        store.setState((s) => {
          const prevTabs = (s.tabsByWorktree[localWt0] ?? []).filter((t) => t.id !== newTabId)
          const prevUnified = (s.unifiedTabsByWorktree[localWt0] ?? []).filter(
            (t) => t.id !== newTabId
          )
          const grp = s.groupsByWorktree[localWt0]![0]!
          const remainingId = prevTabs[0]!.id
          const layoutDraft = recordDraft(s.terminalLayoutsByTabId)
          layoutDraft.delete(newTabId)
          const ptyDraft = recordDraft(s.ptyIdsByTabId)
          ptyDraft.delete(newTabId)
          const relayDraft = recordDraft(s.lastKnownRelayPtyIdByTabId)
          relayDraft.delete(newTabId)
          return {
            activeTabId: remainingId,
            activeTabIdByWorktree: linkRecordWrite(
              { ...s.activeTabIdByWorktree, [localWt0]: remainingId },
              s.activeTabIdByWorktree,
              [localWt0]
            ),
            tabsByWorktree: replaceTabBuckets(s.tabsByWorktree, [[localWt0, prevTabs]]),
            unifiedTabsByWorktree: replaceTabBuckets(s.unifiedTabsByWorktree, [
              [localWt0, prevUnified]
            ]),
            groupsByWorktree: replaceRecordEntries<TabGroup[]>(s.groupsByWorktree, [
              [
                localWt0,
                [
                  {
                    ...grp,
                    tabOrder: [remainingId],
                    activeTabId: remainingId,
                    recentTabIds: [remainingId]
                  }
                ]
              ]
            ]),
            terminalLayoutsByTabId: layoutDraft.finish(),
            ptyIdsByTabId: ptyDraft.finish(),
            lastKnownRelayPtyIdByTabId: relayDraft.finish()
          }
        })
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()

        // 3. Emptying a worktree (deleting activeGroupIdByWorktree, unifiedTabs, groups, layout, tabs, terminalLayouts)
        const wt1TabId = store.getState().tabsByWorktree[localWt1]![0]!.id
        store.setState((s) => {
          const tabsDraft = tabBucketDraft(s.tabsByWorktree)
          tabsDraft.delete(localWt1)
          const unifiedDraft = tabBucketDraft(s.unifiedTabsByWorktree)
          unifiedDraft.delete(localWt1)
          const groupsDraft = recordDraft(s.groupsByWorktree)
          groupsDraft.delete(localWt1)
          const layoutWsDraft = recordDraft(s.layoutByWorktree)
          layoutWsDraft.delete(localWt1)
          const activeGroupDraft = recordDraft(s.activeGroupIdByWorktree)
          activeGroupDraft.delete(localWt1)
          const termLayoutDraft = recordDraft(s.terminalLayoutsByTabId)
          termLayoutDraft.delete(wt1TabId)
          const ptyDraft = recordDraft(s.ptyIdsByTabId)
          ptyDraft.delete(wt1TabId)
          return {
            tabsByWorktree: tabsDraft.finish(),
            unifiedTabsByWorktree: unifiedDraft.finish(),
            groupsByWorktree: groupsDraft.finish(),
            layoutByWorktree: layoutWsDraft.finish(),
            activeGroupIdByWorktree: activeGroupDraft.finish(),
            terminalLayoutsByTabId: termLayoutDraft.finish(),
            ptyIdsByTabId: ptyDraft.finish()
          }
        })
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()

        // Relay edits on a live tab are held back by the session projection, past the record-link
        // walk limit; the pty release after them must diff against the store record, not the projection.
        const liveTab = Object.values(store.getState().tabsByWorktree)
          .flat()
          .find((t) => t.ptyId && (store.getState().ptyIdsByTabId[t.id]?.length ?? 0) > 0)!
        for (let i = 0; i < 70; i += 1) {
          store.setState((s) => ({
            lastKnownRelayPtyIdByTabId: replaceRecordEntries(s.lastKnownRelayPtyIdByTabId, [
              [liveTab.id, `pty-relay-held-${i}`]
            ])
          }))
        }
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()
        store.setState((s) => ({
          tabsByWorktree: replaceTabBuckets(s.tabsByWorktree, [
            [
              liveTab.worktreeId,
              s.tabsByWorktree[liveTab.worktreeId]!.map((t) =>
                t.id === liveTab.id ? { ...t, ptyId: null } : t
              )
            ]
          ]),
          ptyIdsByTabId: replaceRecordEntries<string[]>(s.ptyIdsByTabId, [[liveTab.id, []]]),
          lastKnownRelayPtyIdByTabId: replaceRecordEntries(s.lastKnownRelayPtyIdByTabId, [
            [liveTab.id, 'pty-relay-released']
          ])
        }))
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()

        // A pane split that also refreshes one sleeping-agent record and drops another. Only the
        // runtime partition persists them from this window; main owns them on main-owned partitions.
        const runtimeWt = hosts.find((h) => h.hostId === 'runtime:env-1')!.worktreeIds[0]!
        const sleeping = store.getState().sleepingAgentSessionsByPaneKey
        const sleepingKeys = Object.keys(sleeping)
        const runtimeKey = sleepingKeys.find((key) => sleeping[key]!.worktreeId === runtimeWt)!
        store.setState((s) => {
          const draft = recordDraft(s.sleepingAgentSessionsByPaneKey)
          draft.set(runtimeKey, makeSleepingRecord(runtimeKey, runtimeWt, 1_700_000_900_000))
          draft.delete(sleepingKeys.find((key) => key !== runtimeKey)!)
          const layout = s.terminalLayoutsByTabId[liveTab.id]!
          return {
            sleepingAgentSessionsByPaneKey: draft.finish(),
            terminalLayoutsByTabId: replaceRecordEntries(s.terminalLayoutsByTabId, [
              [liveTab.id, { ...layout, expandedLeafId: layout.activeLeafId }]
            ])
          }
        })
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()
        expect(
          sim.partitions.get('runtime:env-1')?.session.sleepingAgentSessionsByPaneKey?.[runtimeKey]
            ?.updatedAt
        ).toBe(1_700_000_900_000)

        expect(readLayoutFallbackCounter('renderer_save.whole_host_split')).toBe(0)
        expect(readLayoutFallbackCounter('renderer_save.keyed_write_declined')).toBe(0)
        expect(
          sim.partitions.get(LOCAL_EXECUTION_HOST_ID)?.session.activeGroupIdByWorktree?.[localWt1]
        ).toBeUndefined()
        expect(
          sim.partitions.get(LOCAL_EXECUTION_HOST_ID)?.session.activeWorktreeIdsOnShutdown
        ).not.toContain(localWt1)
      } finally {
        unsub()
      }
    } finally {
      if (prevOracle === undefined) {
        delete process.env[LAYOUT_CACHE_ORACLE_ENV]
      } else {
        process.env[LAYOUT_CACHE_ORACLE_ENV] = prevOracle
      }
    }
  })

  it('scopes settledHosts to touchedHosts (3.2) while still falling back to whole write for uncovered unsettled keys or forgotten fields', async () => {
    const prevOracle = process.env[LAYOUT_CACHE_ORACLE_ENV]
    process.env[LAYOUT_CACHE_ORACLE_ENV] = '1'
    try {
      const store = createTestStore()
      const hosts = seedMultiHostStore(store)
      const localWt0 = hosts[0]!.worktreeIds[0]!
      const localTabId = store.getState().tabsByWorktree[localWt0]![0]!.id
      const sshTabId = store.getState().tabsByWorktree[hosts[1]!.worktreeIds[0]!]![0]!.id
      const sim = createPartitionSimulator()
      const acknowledged = new AcknowledgedWorkspaceSessionEntries()
      let flushNow: () => Promise<void> = async () => {}

      const unsub = subscribeWorkspaceSessionHostWrites({
        store,
        api: sim.api,
        acknowledged,
        debounceMs: DEBOUNCE_MS,
        onReady: (controls) => {
          flushNow = controls.flushNow
        }
      })

      try {
        // First write MUST be whole (unacknowledged baseline).
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()
        expect(readLayoutFallbackCounter('renderer_save.whole_host_split')).toBe(1)
        resetLayoutFallbackCounters()

        // Normalizing an UNRELATED field on an untouched host must NOT unsettle local's terminalLayoutsByTabId.
        acknowledged.forgetEntries('ssh:target-1', {
          activeGroupIdByWorktree: [hosts[1]!.worktreeIds[0]!]
        })
        store.setState((s) => ({
          terminalLayoutsByTabId: replaceRecordEntries<TerminalLayoutSnapshot>(
            s.terminalLayoutsByTabId,
            [
              [
                localTabId,
                {
                  ...s.terminalLayoutsByTabId[localTabId]!,
                  expandedLeafId: s.terminalLayoutsByTabId[localTabId]!.activeLeafId
                }
              ]
            ]
          )
        }))
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()
        expect(readLayoutFallbackCounter('renderer_save.whole_host_split')).toBe(0)
        expect(readLayoutFallbackCounter('renderer_save.keyed_write_declined')).toBe(0)

        // Normalizing the SAME field (terminalLayoutsByTabId) on an untouched non-skipped host
        // leaves an uncovered unsettled key -> MUST fall back to whole write so ssh:target-1 resends sshTabId.
        acknowledged.forgetEntries('ssh:target-1', { terminalLayoutsByTabId: [sshTabId] })
        store.setState((s) => ({
          terminalLayoutsByTabId: replaceRecordEntries<TerminalLayoutSnapshot>(
            s.terminalLayoutsByTabId,
            [
              [
                localTabId,
                {
                  ...s.terminalLayoutsByTabId[localTabId]!,
                  expandedLeafId: null
                }
              ]
            ]
          )
        }))
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()
        expect(readLayoutFallbackCounter('renderer_save.keyed_write_declined')).toBe(1)
        expect(readLayoutFallbackCounter('renderer_save.whole_host_split')).toBe(1)

        // After the whole write clears the unsettled key, the next local edit returns to 0 fallbacks.
        resetLayoutFallbackCounters()
        store.setState((s) => ({
          terminalLayoutsByTabId: replaceRecordEntries<TerminalLayoutSnapshot>(
            s.terminalLayoutsByTabId,
            [
              [
                localTabId,
                {
                  ...s.terminalLayoutsByTabId[localTabId]!,
                  expandedLeafId: s.terminalLayoutsByTabId[localTabId]!.activeLeafId
                }
              ]
            ]
          )
        }))
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()
        expect(readLayoutFallbackCounter('renderer_save.whole_host_split')).toBe(0)
        expect(readLayoutFallbackCounter('renderer_save.keyed_write_declined')).toBe(0)
      } finally {
        unsub()
      }
    } finally {
      if (prevOracle === undefined) {
        delete process.env[LAYOUT_CACHE_ORACLE_ENV]
      } else {
        process.env[LAYOUT_CACHE_ORACLE_ENV] = prevOracle
      }
    }
  })
})
