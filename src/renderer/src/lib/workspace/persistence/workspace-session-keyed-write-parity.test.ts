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
import { makeTabGroup, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY } from '../../../../../shared/window-ownership/window-claims'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  readLayoutFallbackCounter,
  resetLayoutFallbackCounters
} from '../../../../../shared/workspace-layout/layout-fallback-counters'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import type { TerminalLayoutSnapshot } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { worktreeWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { AcknowledgedWorkspaceSessionEntries } from './workspace-session-acknowledged-entries'
import { forgetWindowLayoutCopies } from './main-owned-session-saves'
import { setWindowOwnership } from './main-owned-session-write-dedup.test-fixture'
import { createSessionWriteSubscriber } from './session-write-subscriber'
import { patchWorkspaceSessionByHost } from './workspace-session-host-persistence'
import { subscribeWorkspaceSessionHostWrites } from './workspace-session-host-write-subscriber'
import {
  makeSleepingRecord,
  seedMultiHostStore
} from './workspace-session-keyed-write-scoping.test-fixture'
import { createPartitionSimulator } from './workspace-session-partition-simulator.test-fixture'
import { mulberry32 } from '../../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'

const DEBOUNCE_MS = 150

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  'renderer keyed-write parity with whole-host writes',
  () => {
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

    it('randomized parity: 60 mixed multi-host batches match whole-host writes with zero dropped data and zero oracle drift', async () => {
      const prevOracle = process.env[LAYOUT_CACHE_ORACLE_ENV]
      process.env[LAYOUT_CACHE_ORACLE_ENV] = '1'
      try {
        const seedStoreForShape = createTestStore()
        const hosts = seedMultiHostStore(seedStoreForShape)
        const rng = mulberry32(0x915_3a32)
        const pick = <T>(items: readonly T[]): T => items[Math.floor(rng() * items.length)]!
        let seq = 100
        let visitTs = 1_700_000_500_000

        const ops: ((store: ReturnType<typeof createTestStore>) => void)[] = []
        const allWorktrees = hosts.flatMap((h) => h.worktreeIds.map((wt) => ({ host: h, wt })))

        for (let step = 0; step < 60; step += 1) {
          const opsInBatch = 1 + Math.floor(rng() * 3)
          const batchFns: ((store: ReturnType<typeof createTestStore>) => void)[] = []
          for (let j = 0; j < opsInBatch; j += 1) {
            const kind = Math.floor(rng() * 10)
            const target = pick(allWorktrees)
            seq += 1
            const opId = seq
            visitTs += 10
            const ts = visitTs

            if (kind === 0) {
              batchFns.push((store) => {
                store.setState((s) => {
                  const tabId = `tab-r-${opId}`
                  const leafId = `00000000-0000-4000-9000-${String(opId).padStart(12, '0')}`
                  const prevTabs = s.tabsByWorktree[target.wt] ?? []
                  const prevUnified = s.unifiedTabsByWorktree[target.wt] ?? []
                  const prevGroups = s.groupsByWorktree[target.wt] ?? []
                  const grp =
                    prevGroups[0] ??
                    makeTabGroup({
                      id: `grp-r-${opId}`,
                      worktreeId: target.wt,
                      tabOrder: [],
                      activeTabId: null
                    })
                  const isLocal = target.host.hostId === LOCAL_EXECUTION_HOST_ID
                  const ptyId = isLocal ? `pty-r-${opId}` : null
                  const nextGroups =
                    prevGroups.length > 0
                      ? [
                          {
                            ...grp,
                            tabOrder: [...grp.tabOrder, tabId],
                            activeTabId: tabId,
                            recentTabIds: [tabId, ...(grp.recentTabIds ?? [])]
                          },
                          ...prevGroups.slice(1)
                        ]
                      : [{ ...grp, tabOrder: [tabId], activeTabId: tabId, recentTabIds: [tabId] }]
                  return {
                    tabsByWorktree: replaceTabBuckets(s.tabsByWorktree, [
                      [
                        target.wt,
                        [
                          ...prevTabs,
                          makeTab({ id: tabId, worktreeId: target.wt, ptyId, title: `T-${opId}` })
                        ]
                      ]
                    ]),
                    unifiedTabsByWorktree: replaceTabBuckets(s.unifiedTabsByWorktree, [
                      [
                        target.wt,
                        [
                          ...prevUnified,
                          makeUnifiedTab({
                            id: tabId,
                            entityId: tabId,
                            worktreeId: target.wt,
                            groupId: grp.id,
                            label: `T-${opId}`,
                            lastFocusedAt: ts
                          })
                        ]
                      ]
                    ]),
                    groupsByWorktree: replaceRecordEntries(s.groupsByWorktree, [
                      [target.wt, nextGroups]
                    ]),
                    layoutByWorktree: replaceRecordEntries(s.layoutByWorktree, [
                      [
                        target.wt,
                        s.layoutByWorktree[target.wt] ?? { type: 'leaf', groupId: grp.id }
                      ]
                    ]),
                    activeGroupIdByWorktree: replaceRecordEntries(s.activeGroupIdByWorktree, [
                      [target.wt, grp.id]
                    ]),
                    activeTabIdByWorktree: linkRecordWrite(
                      { ...s.activeTabIdByWorktree, [target.wt]: tabId },
                      s.activeTabIdByWorktree,
                      [target.wt]
                    ),
                    terminalLayoutsByTabId: replaceRecordEntries<TerminalLayoutSnapshot>(
                      s.terminalLayoutsByTabId,
                      [
                        [
                          tabId,
                          {
                            root: { type: 'leaf', leafId },
                            activeLeafId: leafId,
                            expandedLeafId: null,
                            ptyIdsByLeafId: ptyId ? { [leafId]: ptyId } : {}
                          }
                        ]
                      ]
                    ),
                    ...(ptyId
                      ? {
                          ptyIdsByTabId: replaceRecordEntries(s.ptyIdsByTabId, [[tabId, [ptyId]]]),
                          lastKnownRelayPtyIdByTabId: replaceRecordEntries(
                            s.lastKnownRelayPtyIdByTabId,
                            [[tabId, ptyId]]
                          )
                        }
                      : {})
                  }
                })
              })
            } else if (kind === 1) {
              batchFns.push((store) => {
                store.setState((s) => {
                  const tabs = s.tabsByWorktree[target.wt] ?? []
                  if (tabs.length === 0) {
                    return s
                  }
                  const tab = tabs[opId % tabs.length]!
                  const existing = s.terminalLayoutsByTabId[tab.id]
                  if (!existing) {
                    return s
                  }
                  const leafA =
                    existing.activeLeafId ??
                    `00000000-0000-4000-a000-${String(opId).padStart(12, '0')}`
                  const leafB = `00000000-0000-4000-b000-${String(opId).padStart(12, '0')}`
                  const nextLayout: TerminalLayoutSnapshot = {
                    root: {
                      type: 'split',
                      direction: 'vertical',
                      ratio: 0.5,
                      first: { type: 'leaf', leafId: leafA },
                      second: { type: 'leaf', leafId: leafB }
                    },
                    activeLeafId: leafB,
                    expandedLeafId: opId % 2 === 0 ? leafB : null,
                    ptyIdsByLeafId: { ...existing.ptyIdsByLeafId, [leafB]: `pty-split-${opId}` },
                    ...(target.host.hostId !== LOCAL_EXECUTION_HOST_ID
                      ? { buffersByLeafId: { [leafB]: `buf-${opId}` } }
                      : {})
                  }
                  return {
                    terminalLayoutsByTabId: replaceRecordEntries(s.terminalLayoutsByTabId, [
                      [tab.id, nextLayout]
                    ])
                  }
                })
              })
            } else if (kind === 2) {
              batchFns.push((store) => {
                store.setState((s) => {
                  const tabs = s.tabsByWorktree[target.wt] ?? []
                  if (tabs.length === 0) {
                    return s
                  }
                  const reversed = tabs.toReversed().map((t, idx) => ({
                    ...t,
                    sortOrder: idx,
                    title: idx === 0 ? `Renamed-${opId}` : t.title
                  }))
                  const unified = (s.unifiedTabsByWorktree[target.wt] ?? []).map((u) =>
                    u.entityId === reversed[0]!.id
                      ? { ...u, label: `Renamed-${opId}`, lastFocusedAt: ts }
                      : u
                  )
                  const groups = (s.groupsByWorktree[target.wt] ?? []).map((g, idx) =>
                    idx === 0 ? { ...g, tabOrder: g.tabOrder.toReversed() } : g
                  )
                  return {
                    tabsByWorktree: replaceTabBuckets(s.tabsByWorktree, [[target.wt, reversed]]),
                    unifiedTabsByWorktree: replaceTabBuckets(s.unifiedTabsByWorktree, [
                      [target.wt, unified]
                    ]),
                    groupsByWorktree: replaceRecordEntries(s.groupsByWorktree, [
                      [target.wt, groups]
                    ])
                  }
                })
              })
            } else if (kind === 3) {
              batchFns.push((store) => {
                store.setState((s) => {
                  const tabs = s.tabsByWorktree[target.wt] ?? []
                  if (tabs.length === 0) {
                    return s
                  }
                  const victim = tabs.at(-1)!
                  const remainingTabs = tabs.slice(0, -1)
                  const remainingUnified = (s.unifiedTabsByWorktree[target.wt] ?? []).filter(
                    (u) => u.entityId !== victim.id
                  )
                  const layoutDraft = recordDraft(s.terminalLayoutsByTabId)
                  layoutDraft.delete(victim.id)
                  const ptyDraft = recordDraft(s.ptyIdsByTabId)
                  ptyDraft.delete(victim.id)
                  const relayDraft = recordDraft(s.lastKnownRelayPtyIdByTabId)
                  relayDraft.delete(victim.id)

                  const nextActiveGlobal =
                    s.activeTabId === victim.id ? (remainingTabs[0]?.id ?? null) : s.activeTabId
                  if (remainingTabs.length === 0) {
                    const tabsDraft = tabBucketDraft(s.tabsByWorktree)
                    tabsDraft.delete(target.wt)
                    const unifiedDraft = tabBucketDraft(s.unifiedTabsByWorktree)
                    unifiedDraft.delete(target.wt)
                    const groupsDraft = recordDraft(s.groupsByWorktree)
                    groupsDraft.delete(target.wt)
                    const wsLayoutDraft = recordDraft(s.layoutByWorktree)
                    wsLayoutDraft.delete(target.wt)
                    const activeGrpDraft = recordDraft(s.activeGroupIdByWorktree)
                    activeGrpDraft.delete(target.wt)
                    return {
                      activeTabId: nextActiveGlobal,
                      activeTabIdByWorktree: linkRecordWrite(
                        { ...s.activeTabIdByWorktree, [target.wt]: null },
                        s.activeTabIdByWorktree,
                        [target.wt]
                      ),
                      tabsByWorktree: tabsDraft.finish(),
                      unifiedTabsByWorktree: unifiedDraft.finish(),
                      groupsByWorktree: groupsDraft.finish(),
                      layoutByWorktree: wsLayoutDraft.finish(),
                      activeGroupIdByWorktree: activeGrpDraft.finish(),
                      terminalLayoutsByTabId: layoutDraft.finish(),
                      ptyIdsByTabId: ptyDraft.finish(),
                      lastKnownRelayPtyIdByTabId: relayDraft.finish()
                    }
                  }
                  const grp = s.groupsByWorktree[target.wt]![0]!
                  const nextOrder = grp.tabOrder.filter((id) => id !== victim.id)
                  const nextActiveInGrp = nextOrder[0] ?? null
                  return {
                    activeTabId: nextActiveGlobal,
                    activeTabIdByWorktree: linkRecordWrite(
                      { ...s.activeTabIdByWorktree, [target.wt]: remainingTabs[0]!.id },
                      s.activeTabIdByWorktree,
                      [target.wt]
                    ),
                    tabsByWorktree: replaceTabBuckets(s.tabsByWorktree, [
                      [target.wt, remainingTabs]
                    ]),
                    unifiedTabsByWorktree: replaceTabBuckets(s.unifiedTabsByWorktree, [
                      [target.wt, remainingUnified]
                    ]),
                    groupsByWorktree: replaceRecordEntries<TabGroup[]>(s.groupsByWorktree, [
                      [
                        target.wt,
                        [
                          {
                            ...grp,
                            tabOrder: nextOrder,
                            activeTabId: nextActiveInGrp,
                            recentTabIds: (grp.recentTabIds ?? []).filter((id) => id !== victim.id)
                          }
                        ]
                      ]
                    ]),
                    terminalLayoutsByTabId: layoutDraft.finish(),
                    ptyIdsByTabId: ptyDraft.finish(),
                    lastKnownRelayPtyIdByTabId: relayDraft.finish()
                  }
                })
              })
            } else if (kind === 4) {
              batchFns.push((store) => {
                store.setState((s) => {
                  const firstTab = s.tabsByWorktree[target.wt]?.[0]?.id ?? null
                  const visitKey =
                    target.host.hostId === LOCAL_EXECUTION_HOST_ID
                      ? target.wt
                      : `${target.host.hostId}|${target.wt}`
                  return {
                    activeRepoId: target.host.repoId,
                    activeWorktreeId: target.wt,
                    activeWorkspaceKey: worktreeWorkspaceKey(target.wt),
                    activeWorkspaceExecutionHostId: target.host.hostId,
                    activeTabId: firstTab,
                    lastVisitedAtByWorktreeId: replaceRecordEntries(s.lastVisitedAtByWorktreeId, [
                      [visitKey, ts]
                    ])
                  }
                })
              })
            } else if (kind === 5) {
              batchFns.push((store) => {
                store.setState((s) => {
                  const localWt = hosts[0]!.worktreeIds[opId % hosts[0]!.worktreeIds.length]!
                  const tabs = s.tabsByWorktree[localWt] ?? []
                  if (tabs.length === 0) {
                    return s
                  }
                  const tab = tabs[0]!
                  const hasPty = (s.ptyIdsByTabId[tab.id]?.length ?? 0) > 0
                  const nextPty = hasPty ? null : `pty-live-${opId}`
                  const nextTabs = tabs.map((t, idx) => (idx === 0 ? { ...t, ptyId: nextPty } : t))
                  const ptyDraft = recordDraft(s.ptyIdsByTabId)
                  const relayDraft = recordDraft(s.lastKnownRelayPtyIdByTabId)
                  if (nextPty) {
                    ptyDraft.set(tab.id, [nextPty])
                    relayDraft.set(tab.id, nextPty)
                  } else {
                    ptyDraft.set(tab.id, [])
                    relayDraft.delete(tab.id)
                  }
                  return {
                    tabsByWorktree: replaceTabBuckets(s.tabsByWorktree, [[localWt, nextTabs]]),
                    ptyIdsByTabId: ptyDraft.finish(),
                    lastKnownRelayPtyIdByTabId: relayDraft.finish()
                  }
                })
              })
            } else if (kind === 8) {
              // A record-valued global: add or drop one environment's paired close intents.
              batchFns.push((store) => {
                store.setState((s) => {
                  const env = opId % 2 === 0 ? 'env-a' : 'env-b'
                  const { [env]: held, ...rest } =
                    s.pairedTerminalTabCloseIntentsByEnvironment ?? {}
                  return {
                    pairedTerminalTabCloseIntentsByEnvironment: held
                      ? rest
                      : {
                          ...rest,
                          [env]: [
                            {
                              hostTabIds: [`host-tab-${opId}`],
                              worktreeId: target.wt,
                              closedAt: ts
                            }
                          ]
                        }
                  }
                })
              })
            } else if (kind === 7) {
              // Sleeping-agent records: add, refresh or drop one for a pane on the target workspace.
              batchFns.push((store) => {
                store.setState((s) => {
                  const existing = Object.keys(s.sleepingAgentSessionsByPaneKey).filter(
                    (key) => s.sleepingAgentSessionsByPaneKey[key]!.worktreeId === target.wt
                  )
                  const draft = recordDraft(s.sleepingAgentSessionsByPaneKey)
                  if (existing.length > 0 && opId % 3 === 0) {
                    draft.delete(existing[0]!)
                  } else {
                    const key = existing[0] ?? `tab-sleep-${opId}:leaf`
                    draft.set(key, makeSleepingRecord(key, target.wt, ts))
                  }
                  return { sleepingAgentSessionsByPaneKey: draft.finish() }
                })
              })
            } else if (kind === 6) {
              // The relay projection holds back this edit (tab keeps its pty); a later edit must still diff cleanly.
              batchFns.push((store) => {
                store.setState((s) => {
                  const tab = (s.tabsByWorktree[target.wt] ?? []).find(
                    (t) => t.ptyId && (s.ptyIdsByTabId[t.id]?.length ?? 0) > 0
                  )
                  if (!tab) {
                    return s
                  }
                  return {
                    lastKnownRelayPtyIdByTabId: replaceRecordEntries(s.lastKnownRelayPtyIdByTabId, [
                      [tab.id, `pty-relay-${opId}`]
                    ])
                  }
                })
              })
            } else {
              batchFns.push((store) => {
                store.setState((s) => ({
                  activeTabTypeByWorktree: linkRecordWrite(
                    {
                      ...s.activeTabTypeByWorktree,
                      [target.wt]: opId % 2 === 0 ? ('terminal' as const) : ('browser' as const)
                    },
                    s.activeTabTypeByWorktree,
                    [target.wt]
                  )
                }))
              })
            }
          }
          ops.push((store) => {
            for (const fn of batchFns) {
              fn(store)
            }
          })
        }

        const runSequence = async (mode: 'keyed' | 'whole') => {
          vi.setSystemTime(1_700_000_000_000)
          forgetWindowLayoutCopies()
          resetLayoutFallbackCounters()
          const store = createTestStore()
          seedMultiHostStore(store)
          const sim = createPartitionSimulator()
          const ack = new AcknowledgedWorkspaceSessionEntries()
          const errors: unknown[] = []
          let flush: () => Promise<void> = async () => {}
          const stop =
            mode === 'keyed'
              ? subscribeWorkspaceSessionHostWrites({
                  store,
                  api: sim.api,
                  acknowledged: ack,
                  debounceMs: DEBOUNCE_MS,
                  onPersistError: (err) => {
                    errors.push(err)
                  },
                  onReady: (c) => {
                    flush = c.flushNow
                  }
                })
              : createSessionWriteSubscriber({
                  store,
                  debounceMs: DEBOUNCE_MS,
                  onPersistError: (err) => {
                    errors.push(err)
                  },
                  persist: ({ patch, fields }) =>
                    patchWorkspaceSessionByHost(sim.api, patch, store.getState(), ack, fields)
                      .written,
                  onReady: (c) => {
                    flush = c.flushNow
                  }
                })
          try {
            await vi.advanceTimersByTimeAsync(200)
            await flush()
            resetLayoutFallbackCounters()
            const snapshots: ReturnType<typeof sim.snapshot>[] = []
            for (const step of ops) {
              step(store)
              await vi.advanceTimersByTimeAsync(200)
              await flush()
              snapshots.push(structuredClone(sim.snapshot()))
            }
            return {
              errors,
              snapshots,
              wholeSplits: readLayoutFallbackCounter('renderer_save.whole_host_split'),
              declined: readLayoutFallbackCounter('renderer_save.keyed_write_declined')
            }
          } finally {
            stop()
          }
        }

        const keyedResult = await runSequence('keyed')
        const wholeResult = await runSequence('whole')

        expect(keyedResult.errors).toEqual([])
        expect(wholeResult.errors).toEqual([])
        expect(keyedResult.wholeSplits).toBeLessThan(10)
        expect(wholeResult.wholeSplits).toBeGreaterThan(40)

        for (let i = 0; i < keyedResult.snapshots.length; i += 1) {
          expect(keyedResult.snapshots[i], `step ${i} keyed != whole`).toEqual(
            wholeResult.snapshots[i]
          )
        }
      } finally {
        if (prevOracle === undefined) {
          delete process.env[LAYOUT_CACHE_ORACLE_ENV]
        } else {
          process.env[LAYOUT_CACHE_ORACLE_ENV] = prevOracle
        }
      }
    })
  }
)
