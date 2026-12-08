// Perf contract + full-recompute oracle for incremental main-surface window graph installs.

import { describe, expect, it, vi } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import {
  resetLayoutFallbackCounters,
  snapshotLayoutFallbackCounters
} from '../../../shared/workspace-layout/layout-fallback-counters'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  HEADLESS_RUNTIME_WINDOW_ID,
  type RuntimeMountedLeaf,
  type RuntimeRendererSyncWindowGraph
} from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeLeafRecord } from '../terminal/records/runtime-terminal-state-records'
import { OrderedTerminalCandidates } from '../terminal/identity/ordered-terminal-candidates'
import type { TerminalIdentitySource } from '../terminal/identity/terminal-identity-source'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../terminal/layout/orca-runtime-layout-owner-start-fixture'

function uuid(index: number): string {
  const hex = index.toString(16).padStart(12, '0')
  return `00000000-0000-4000-8000-${hex}`
}

function seedLargeSession(workspaceCount: number): {
  session: WorkspaceSessionState
  activeTabId: string
  activeLeafA: string
  activeLeafB: string
} {
  const session = getDefaultWorkspaceSession()
  session.activeTabIdByWorktree = {}
  session.terminalLayoutsByTabId = {}
  const activeTabId = uuid(1)
  const activeLeafA = uuid(2)
  const activeLeafB = uuid(3)
  let seq = 10

  for (let i = 0; i < workspaceCount; i++) {
    const wt = i === 0 ? WORKTREE_ID : `repo-1::/workspace/wt-${i}`
    const tabId = i === 0 ? activeTabId : uuid(seq++)
    const leafA = i === 0 ? activeLeafA : uuid(seq++)
    const leafB = i === 0 ? activeLeafB : uuid(seq++)
    session.tabsByWorktree[wt] = [
      {
        id: tabId,
        worktreeId: wt,
        title: `Shell ${i}`,
        customTitle: null,
        color: null,
        ptyId: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    session.activeTabIdByWorktree[wt] = tabId
    session.terminalLayoutsByTabId[tabId] = {
      root: {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', leafId: leafA },
        second: { type: 'leaf', leafId: leafB }
      },
      activeLeafId: leafA,
      expandedLeafId: null,
      ptyIdsByLeafId: {}
    }
  }
  return { session, activeTabId, activeLeafA, activeLeafB }
}

type RuntimeInternals = {
  tabs: ReadonlyMap<
    string,
    { tabId: string; worktreeId: string; title: string; activeLeafId: string }
  >
  leaves: ReadonlyMap<string, RuntimeLeafRecord>
  leavesByPtyId: ReadonlyMap<string, readonly RuntimeLeafRecord[]>
  terminalIdentity: TerminalIdentitySource
  findLeafById: (leafId: string) => RuntimeLeafRecord | undefined
}

function internalsOf(runtime: unknown): RuntimeInternals {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test inspects runtime maps and findLeafById for oracle parity.
  return runtime as RuntimeInternals
}

/** Order-sensitive state snapshot: tab/leaf insertion order, leavesByPtyId, paneCandidates, and findLeafById must match full install. */
function snapshotRuntimeState(runtime: unknown, probeLeafIds: readonly string[]) {
  const rt = internalsOf(runtime)
  const tabs = [...rt.tabs.entries()].map(([id, tab]) => [
    id,
    {
      tabId: tab.tabId,
      worktreeId: tab.worktreeId,
      title: tab.title,
      activeLeafId: tab.activeLeafId
    }
  ])
  const leaves = [...rt.leaves.entries()].map(([key, leaf]) => [
    key,
    {
      tabId: leaf.tabId,
      worktreeId: leaf.worktreeId,
      leafId: leaf.leafId,
      paneRuntimeId: leaf.paneRuntimeId,
      ptyId: leaf.ptyId,
      connected: leaf.connected,
      writable: leaf.writable,
      paneTitle: leaf.paneTitle,
      title: leaf.title,
      parked: Boolean(leaf.parked)
    }
  ])
  const byPty = [...rt.leavesByPtyId.entries()].map(([ptyId, group]) => [
    ptyId,
    group.map((leaf) => `${leaf.tabId}::${leaf.leafId}`)
  ])
  const candidatesByLeafId = [...rt.leaves.values()].map((leaf) => [
    leaf.leafId,
    [...rt.terminalIdentity.paneCandidates.leavesForId(leaf.leafId)]
  ])
  const foundById = probeLeafIds.map((leafId) => {
    const found = rt.findLeafById(leafId)
    return [leafId, found ? `${found.tabId}::${found.leafId}:${found.ptyId ?? 'none'}` : null]
  })
  return { tabs, leaves, byPty, candidatesByLeafId, foundById }
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function attachLocalPartitionHost(store: Record<string, unknown>): void {
  store.getWorkspaceSessionHostIds = () => ['local']
  store.getAllWorkspaceSessionPartitionIds = () => ['local']
}

describe('incremental main-surface window graph installs', () => {
  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'perf contract: split, mount, close, and rebind across 2,000 workspaces avoid stale-leaf scans and candidate-index clears',
    async () => {
      const { runtime, store } = setupLayoutOwnerRuntime()
      attachLocalPartitionHost(store)
      const { session, activeTabId, activeLeafA, activeLeafB } = seedLargeSession(2000)
      session.terminalLayoutsByTabId[activeTabId]!.ptyIdsByLeafId = { [activeLeafA]: 'pty-live-a' }
      store.setWorkspaceSession(session)
      runtime.attachWindow(1)
      runtime.registerPty('pty-live-a', WORKTREE_ID, null, {
        tabId: activeTabId,
        leafId: activeLeafA
      })

      const initialMounted: RuntimeMountedLeaf[] = [
        {
          tabId: activeTabId,
          leafId: activeLeafA,
          paneRuntimeId: 101,
          parked: false,
          paneTitle: 'Initial A'
        }
      ]
      const baseGraph = (mountedLeaves: RuntimeMountedLeaf[]): RuntimeRendererSyncWindowGraph => ({
        tabs: [],
        leaves: [],
        mountedLeaves,
        rendererGeneration: 'gen-1'
      })
      await runtime.syncWindowGraph(1, baseGraph(initialMounted))
      await flushMicrotasks()

      resetLayoutFallbackCounters()
      const clearSpy = vi.spyOn(OrderedTerminalCandidates.prototype, 'clear')

      let nextUuid = 100_000
      for (let i = 0; i < 15; i++) {
        const splitLeaf = uuid(nextUuid++)
        const splitPty = `pty-split-${i}`
        const current = store.getWorkspaceSession()
        const prevLayout = current.terminalLayoutsByTabId[activeTabId]!
        // Split pane: add a leaf and bind a live PTY
        const afterSplit: WorkspaceSessionState = {
          ...current,
          terminalLayoutsByTabId: {
            ...current.terminalLayoutsByTabId,
            [activeTabId]: {
              ...prevLayout,
              root: {
                type: 'split',
                direction: 'horizontal',
                ratio: 0.5,
                first: prevLayout.root!,
                second: { type: 'leaf', leafId: splitLeaf }
              },
              ptyIdsByLeafId: {
                ...prevLayout.ptyIdsByLeafId,
                [activeLeafA]: 'pty-live-a',
                [splitLeaf]: splitPty
              }
            }
          }
        }
        store.setWorkspaceSession(afterSplit)
        runtime.registerPty(splitPty, WORKTREE_ID, null, { tabId: activeTabId, leafId: splitLeaf })
        await runtime.syncWindowGraph(
          1,
          baseGraph([
            ...initialMounted,
            {
              tabId: activeTabId,
              leafId: splitLeaf,
              paneRuntimeId: 200 + i,
              parked: false,
              paneTitle: `Split ${i}`
            }
          ])
        )

        // Close pane: remove the split leaf
        const afterClose: WorkspaceSessionState = {
          ...afterSplit,
          terminalLayoutsByTabId: {
            ...afterSplit.terminalLayoutsByTabId,
            [activeTabId]: {
              root: {
                type: 'split',
                direction: 'horizontal',
                ratio: 0.5,
                first: { type: 'leaf', leafId: activeLeafA },
                second: { type: 'leaf', leafId: activeLeafB }
              },
              activeLeafId: activeLeafA,
              expandedLeafId: null,
              ptyIdsByLeafId: { [activeLeafA]: 'pty-live-a' }
            }
          }
        }
        store.setWorkspaceSession(afterClose)
        await runtime.syncWindowGraph(1, baseGraph(initialMounted))
      }
      const fallbacks = snapshotLayoutFallbackCounters()

      expect(fallbacks['window_graph.stale_leaves_full_scan'] ?? 0).toBe(0)
      expect(clearSpy).not.toHaveBeenCalled()
      clearSpy.mockRestore()
    }
  )

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'oracle: incremental installs match a fresh full-install runtime in order and findLeafById across split, swap, tab reorder, multi-window, headless, and reload',
    async () => {
      const incremental = setupLayoutOwnerRuntime()
      attachLocalPartitionHost(incremental.store)
      const {
        session: initialSession,
        activeTabId,
        activeLeafA,
        activeLeafB
      } = seedLargeSession(25)
      incremental.store.setWorkspaceSession(initialSession)
      incremental.runtime.attachWindow(1)

      const livePtys = new Map<
        string,
        { worktreeId: string; tabId: string; leafId: string; connected: boolean }
      >()
      const registerLivePty = (
        ptyId: string,
        worktreeId: string,
        tabId: string,
        leafId: string
      ) => {
        livePtys.set(ptyId, { worktreeId, tabId, leafId, connected: true })
        incremental.runtime.registerPty(ptyId, worktreeId, null, { tabId, leafId })
      }
      const leafC = uuid(500)
      const tab2Id = uuid(501)
      const leafD = uuid(502)
      const probeLeafIds = [activeLeafA, activeLeafB, leafC, leafD]
      const assertMatchesFreshOracle = async (mountedLeaves: RuntimeMountedLeaf[]) => {
        const oracle = setupLayoutOwnerRuntime()
        attachLocalPartitionHost(oracle.store)
        oracle.store.setWorkspaceSession(structuredClone(incremental.store.getWorkspaceSession()))
        oracle.runtime.attachWindow(1)
        for (const [ptyId, info] of livePtys) {
          oracle.runtime.registerPty(ptyId, info.worktreeId, null, {
            tabId: info.tabId,
            leafId: info.leafId
          })
          if (!info.connected) {
            oracle.runtime.onPtyExit(ptyId, 0)
          }
        }
        await oracle.runtime.syncWindowGraph(1, {
          tabs: [],
          leaves: [],
          mountedLeaves,
          rendererGeneration: 'gen-1'
        })
        await flushMicrotasks()
        expect(snapshotRuntimeState(incremental.runtime, probeLeafIds)).toEqual(
          snapshotRuntimeState(oracle.runtime, probeLeafIds)
        )
        expect(
          incremental.runtime.sidebarFacts?.getWorkspaceActivityFacts().facts[WORKTREE_ID]
        ).toEqual(oracle.runtime.sidebarFacts?.getWorkspaceActivityFacts().facts[WORKTREE_ID])
      }

      // Step 1: initial full sync (also warms LeafIdIndex before incremental installs)
      let mounted: RuntimeMountedLeaf[] = [
        {
          tabId: activeTabId,
          leafId: activeLeafA,
          paneRuntimeId: 10,
          parked: false,
          paneTitle: 'A0'
        }
      ]
      await incremental.runtime.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        mountedLeaves: mounted,
        rendererGeneration: 'gen-1'
      })
      await flushMicrotasks()
      await assertMatchesFreshOracle(mounted)

      // Step 2: bind PTY + split new leaf + mount both (verifies LeafIdIndex stays fresh after patchLeaves)
      const s2: WorkspaceSessionState = {
        ...incremental.store.getWorkspaceSession(),
        terminalLayoutsByTabId: {
          ...incremental.store.getWorkspaceSession().terminalLayoutsByTabId,
          [activeTabId]: {
            root: {
              type: 'split',
              direction: 'horizontal',
              ratio: 0.5,
              first: {
                type: 'split',
                direction: 'vertical',
                ratio: 0.5,
                first: { type: 'leaf', leafId: activeLeafA },
                second: { type: 'leaf', leafId: activeLeafB }
              },
              second: { type: 'leaf', leafId: leafC }
            },
            activeLeafId: leafC,
            expandedLeafId: null,
            ptyIdsByLeafId: { [activeLeafA]: 'pty-a', [leafC]: 'pty-c' }
          }
        }
      }
      incremental.store.setWorkspaceSession(s2)
      registerLivePty('pty-a', WORKTREE_ID, activeTabId, activeLeafA)
      registerLivePty('pty-c', WORKTREE_ID, activeTabId, leafC)
      mounted = [
        {
          tabId: activeTabId,
          leafId: activeLeafA,
          paneRuntimeId: 10,
          parked: false,
          paneTitle: 'A1'
        },
        { tabId: activeTabId, leafId: leafC, paneRuntimeId: 12, parked: false, paneTitle: 'C1' }
      ]
      await incremental.runtime.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        mountedLeaves: mounted,
        rendererGeneration: 'gen-1'
      })
      await flushMicrotasks()
      await assertMatchesFreshOracle(mounted)

      // Step 2b: swap pane order (activeLeafB before activeLeafA) + verify exact leaf map order
      const s2Swap: WorkspaceSessionState = {
        ...s2,
        terminalLayoutsByTabId: {
          ...s2.terminalLayoutsByTabId,
          [activeTabId]: {
            ...s2.terminalLayoutsByTabId[activeTabId]!,
            root: {
              type: 'split',
              direction: 'horizontal',
              ratio: 0.5,
              first: {
                type: 'split',
                direction: 'vertical',
                ratio: 0.5,
                first: { type: 'leaf', leafId: activeLeafB },
                second: { type: 'leaf', leafId: activeLeafA }
              },
              second: { type: 'leaf', leafId: leafC }
            }
          }
        }
      }
      incremental.store.setWorkspaceSession(s2Swap)
      await incremental.runtime.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        mountedLeaves: mounted,
        rendererGeneration: 'gen-1'
      })
      await flushMicrotasks()
      await assertMatchesFreshOracle(mounted)

      // Step 2c: add second tab then reorder tabs in WORKTREE_ID + verify exact tab/leaf order
      const s2TabAdd: WorkspaceSessionState = {
        ...s2Swap,
        tabsByWorktree: {
          ...s2Swap.tabsByWorktree,
          [WORKTREE_ID]: [
            ...s2Swap.tabsByWorktree[WORKTREE_ID]!,
            {
              id: tab2Id,
              worktreeId: WORKTREE_ID,
              title: 'Shell Extra',
              customTitle: null,
              color: null,
              ptyId: null,
              sortOrder: 1,
              createdAt: 2
            }
          ]
        },
        terminalLayoutsByTabId: {
          ...s2Swap.terminalLayoutsByTabId,
          [tab2Id]: {
            root: { type: 'leaf', leafId: leafD },
            activeLeafId: leafD,
            expandedLeafId: null,
            ptyIdsByLeafId: {}
          }
        }
      }
      incremental.store.setWorkspaceSession(s2TabAdd)
      await incremental.runtime.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        mountedLeaves: mounted,
        rendererGeneration: 'gen-1'
      })
      await flushMicrotasks()
      await assertMatchesFreshOracle(mounted)

      const s2TabReorder: WorkspaceSessionState = {
        ...s2TabAdd,
        tabsByWorktree: {
          ...s2TabAdd.tabsByWorktree,
          [WORKTREE_ID]: s2TabAdd.tabsByWorktree[WORKTREE_ID]!.toReversed()
        }
      }
      incremental.store.setWorkspaceSession(s2TabReorder)
      await incremental.runtime.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        mountedLeaves: mounted,
        rendererGeneration: 'gen-1'
      })
      await flushMicrotasks()
      await assertMatchesFreshOracle(mounted)

      // Step 2d: second window mounts leafD then closes (dropWindow merges mounts back)
      incremental.runtime.attachWindow(2)
      const mountedW2: RuntimeMountedLeaf[] = [
        { tabId: tab2Id, leafId: leafD, paneRuntimeId: 20, parked: false, paneTitle: 'D-win2' }
      ]
      await incremental.runtime.syncWindowGraph(2, {
        tabs: [],
        leaves: [],
        mountedLeaves: mountedW2,
        rendererGeneration: 'gen-2'
      })
      await flushMicrotasks()
      await assertMatchesFreshOracle([...mounted, ...mountedW2])
      incremental.runtime.markGraphUnavailable(2)
      await incremental.runtime.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        mountedLeaves: mounted,
        rendererGeneration: 'gen-1'
      })
      await flushMicrotasks()
      await assertMatchesFreshOracle(mounted)

      // Step 2e: all windows close -> headless install resets composer cleanly, then window 1 reattaches and resumes matching oracle
      incremental.runtime.markGraphUnavailable(1)
      await incremental.runtime.syncWindowGraph(HEADLESS_RUNTIME_WINDOW_ID, {
        tabs: [],
        leaves: [],
        mountedLeaves: [],
        rendererGeneration: 'gen-headless'
      })
      incremental.runtime.attachWindow(1)
      await incremental.runtime.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        mountedLeaves: mounted,
        rendererGeneration: 'gen-1'
      })
      await flushMicrotasks()
      await assertMatchesFreshOracle(mounted)

      // Step 3: close leafC and tab2, park leafA
      incremental.runtime.onPtyExit('pty-c', 0)
      livePtys.delete('pty-c')
      const s3Layouts = { ...s2TabReorder.terminalLayoutsByTabId }
      delete s3Layouts[tab2Id]
      const s3: WorkspaceSessionState = {
        ...s2TabReorder,
        tabsByWorktree: {
          ...s2TabReorder.tabsByWorktree,
          [WORKTREE_ID]: [s2.tabsByWorktree[WORKTREE_ID]![0]!]
        },
        terminalLayoutsByTabId: {
          ...s3Layouts,
          [activeTabId]: {
            root: {
              type: 'split',
              direction: 'horizontal',
              ratio: 0.5,
              first: { type: 'leaf', leafId: activeLeafA },
              second: { type: 'leaf', leafId: activeLeafB }
            },
            activeLeafId: activeLeafA,
            expandedLeafId: null,
            ptyIdsByLeafId: { [activeLeafA]: 'pty-a' }
          }
        }
      }
      incremental.store.setWorkspaceSession(s3)
      mounted = [
        {
          tabId: activeTabId,
          leafId: activeLeafA,
          paneRuntimeId: 10,
          parked: true,
          paneTitle: 'A2'
        }
      ]
      await incremental.runtime.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        mountedLeaves: mounted,
        rendererGeneration: 'gen-1'
      })
      await flushMicrotasks()
      await assertMatchesFreshOracle(mounted)

      // Step 4: sleep (unbind pty-a & exit) then wake (new pty-a2) + full reload without delta
      incremental.runtime.onPtyExit('pty-a', 0)
      livePtys.delete('pty-a')
      const s4: WorkspaceSessionState = {
        ...s3,
        terminalLayoutsByTabId: {
          ...s3.terminalLayoutsByTabId,
          [activeTabId]: {
            ...s3.terminalLayoutsByTabId[activeTabId]!,
            ptyIdsByLeafId: {}
          }
        }
      }
      incremental.store.setWorkspaceSession(s4)
      await incremental.runtime.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        mountedLeaves: mounted,
        rendererGeneration: 'gen-1'
      })
      await flushMicrotasks()
      await assertMatchesFreshOracle(mounted)

      const s5: WorkspaceSessionState = {
        ...s4,
        terminalLayoutsByTabId: {
          ...s4.terminalLayoutsByTabId,
          [activeTabId]: {
            ...s4.terminalLayoutsByTabId[activeTabId]!,
            ptyIdsByLeafId: { [activeLeafA]: 'pty-a2' }
          }
        }
      }
      incremental.store.setWorkspaceSession(structuredClone(s5))
      registerLivePty('pty-a2', WORKTREE_ID, activeTabId, activeLeafA)
      mounted = [
        {
          tabId: activeTabId,
          leafId: activeLeafA,
          paneRuntimeId: 10,
          parked: false,
          paneTitle: 'A3'
        }
      ]
      await incremental.runtime.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        mountedLeaves: mounted,
        rendererGeneration: 'gen-1'
      })
      await flushMicrotasks()
      await assertMatchesFreshOracle(mounted)
    }
  )
})
