// Perf contract (scale-audit Flow 5 — paired-client-snapshot): session.tabs.listAll and
// session.tabs.subscribeAll project ~3,925 worktrees (~7,850 terminal tabs). Previously
// findPtyForMobileTerminalTab scanned ptysById.values() per tab and called this.paneOfPty(pty) ->
// mainSurfaces().findPaneForPty() -> index.surfaces() -> cachedPartition() on every check
// (~927 ms of main CPU and 334 ms stalls).
// createMobileTerminalPtyLookup must capture the pane reader once per slice, resolve paneOf in
// O(|ptysById|) instead of O(|tabs| * |ptysById|), and match a full-scan oracle on every tab.

import { describe, expect, it, vi } from 'vitest'
import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { FIRST_PANE_ID } from '../../../../shared/workspace-layout/pane-key'
import { isTerminalLeafId, makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { OrcaRuntimeService } from '../../orca-runtime'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { PtyPane, PtyPaneOf, PtyPaneSource } from '../../terminal/surface/pty-pane-query'
import { createMobileTerminalPtyLookup } from './mobile-terminal-pty-lookup'

function paneKeyOf(tab: RuntimeMobileSessionTerminalTab): string {
  return isTerminalLeafId(tab.leafId)
    ? makePaneKey(tab.parentTabId, tab.leafId)
    : `${tab.parentTabId}:${/^pane:(\d+)$/.exec(tab.leafId)?.[1] ?? tab.leafId}`
}

function makeTerminalTab(
  parentTabId: string,
  leafId: string,
  ptyId: string | null = null
): RuntimeMobileSessionTerminalTab {
  return {
    type: 'terminal',
    id: `${parentTabId}:${leafId}`,
    parentTabId,
    leafId,
    title: 'Terminal',
    isActive: false,
    ptyId
  }
}

function oracleFindPty(
  ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>,
  paneOf: PtyPaneOf,
  worktreeId: string,
  tab: RuntimeMobileSessionTerminalTab,
  options: { allowWorktreeOnlyMatch?: boolean } = {}
): RuntimePtyWorktreeRecord | null {
  const snapshotPtyId = tab.ptyId ?? tab.parentLayout?.ptyIdsByLeafId?.[tab.leafId] ?? null
  const paneKey = paneKeyOf(tab)
  if (snapshotPtyId) {
    const pty = ptysById.get(snapshotPtyId)
    if (!pty) {
      return null
    }
    const r = paneOf(pty)
    if (pty.worktreeId === worktreeId && r.tabId === tab.parentTabId && r.paneKey === paneKey) {
      return pty
    }
    if (options.allowWorktreeOnlyMatch === true && pty.worktreeId === worktreeId) {
      if (r.tabId === null && r.paneKey === null) {
        return pty
      }
    }
    return null
  }
  const paneKeys = new Set([`${tab.parentTabId}:${tab.leafId}`])
  if (tab.leafId === `pane:${FIRST_PANE_ID}`) {
    paneKeys.add(`${tab.parentTabId}:${FIRST_PANE_ID}`)
  }
  for (const pty of ptysById.values()) {
    const recorded = paneOf(pty)
    if (recorded.tabId === tab.parentTabId && recorded.paneKey && paneKeys.has(recorded.paneKey)) {
      return pty
    }
  }
  return null
}

describe('mobile-terminal-pty-lookup scale contract (paired-client-snapshot)', () => {
  it('resolves 7,850 terminal tabs across 3,925 workspaces in O(|ptysById|) paneOf calls and matches full-scan oracle', () => {
    const ptysById = new Map<string, RuntimePtyWorktreeRecord>()
    const paneByPtyId = new Map<string, PtyPane>()

    const addPty = (
      ptyId: string,
      worktreeId: string,
      tabId: string | null,
      paneKey: string | null
    ) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: lookup only reads ptyId and worktreeId.
      ptysById.set(ptyId, { ptyId, worktreeId } as RuntimePtyWorktreeRecord)
      paneByPtyId.set(ptyId, { tabId, paneKey, recordedAtGraphSequence: 1 })
    }

    for (let i = 0; i < 18; i++) {
      const wt = `repo::/fleet/wt-${i * 200}`
      const tabId = `tab-${i * 200}-0`
      const leafId = `${i.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
      addPty(`pty-${i}`, wt, tabId, makePaneKey(tabId, leafId))
    }
    // Legacy pane:1 tie-break case + unrecorded worktree-only fallback case
    addPty('pty-legacy-first', 'repo::/fleet/wt-5', 'tab-5-1', 'tab-5-1:1')
    addPty('pty-legacy-second', 'repo::/fleet/wt-5', 'tab-5-1', 'tab-5-1:pane:1')
    addPty('pty-unrecorded', 'repo::/fleet/wt-9', null, null)

    let captureCalls = 0
    let paneOfCalls = 0
    const rawPaneOf: PtyPaneOf = (pty) =>
      paneByPtyId.get(pty.ptyId) ?? { tabId: null, paneKey: null, recordedAtGraphSequence: 0 }

    const lookup = createMobileTerminalPtyLookup(
      { getById: (ptyId) => ptysById.get(ptyId), listAll: () => ptysById.values() },
      () => {
        captureCalls++
        return (pty) => {
          paneOfCalls++
          return rawPaneOf(pty)
        }
      },
      paneKeyOf
    )

    let matches = 0
    for (let w = 0; w < 3_925; w++) {
      const wt = `repo::/fleet/wt-${w}`
      const leafId0 = `${(w % 18 === 0 && w < 3_600 ? w / 200 : w).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
      const tab0 = makeTerminalTab(
        `tab-${w}-0`,
        w % 200 === 0 && w / 200 < 18
          ? `${(w / 200).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
          : leafId0,
        w === 9 ? 'pty-unrecorded' : w === 0 ? 'pty-0' : null
      )
      const tab1 = makeTerminalTab(`tab-${w}-1`, w === 5 ? `pane:${FIRST_PANE_ID}` : 'pane:2')

      for (const tab of [tab0, tab1]) {
        const opts = { allowWorktreeOnlyMatch: true }
        const actual = lookup.findPty(wt, tab, opts)
        const expected = oracleFindPty(ptysById, rawPaneOf, wt, tab, opts)
        expect(actual).toBe(expected)
        if (actual) {
          matches++
        }
      }
    }

    expect(matches).toBe(20)
    // Before fix: captureCalls/surfaces() was called ~165,000 times (7,850 tabs * 21 ptys).
    expect(captureCalls).toBe(1)
    expect(paneOfCalls).toBeLessThanOrEqual(ptysById.size + 4)

    // Mid-slice pane mutation + invalidate() must match a fresh full scan (no stale old-pane hit).
    const movedTab = makeTerminalTab('tab-0-0', '00000000-0000-4000-8000-000000000000', null)
    const destTab = makeTerminalTab('tab-99-0', 'pane:2', null)
    expect(lookup.findPty('repo::/fleet/wt-0', movedTab)?.ptyId).toBe('pty-0')
    paneByPtyId.set('pty-0', {
      tabId: 'tab-99-0',
      paneKey: 'tab-99-0:pane:2',
      recordedAtGraphSequence: 2
    })
    lookup.invalidate()
    for (const [wt, tab] of [
      ['repo::/fleet/wt-0', movedTab],
      ['repo::/fleet/wt-99', destTab]
    ] as const) {
      expect(lookup.findPty(wt, tab)).toBe(oracleFindPty(ptysById, rawPaneOf, wt, tab))
    }
    expect(lookup.findPty('repo::/fleet/wt-0', movedTab)).toBeNull()
    expect(lookup.findPty('repo::/fleet/wt-99', destTab)?.ptyId).toBe('pty-0')
  })

  it('collectMobileSessionTabsFrames shares one pane lookup per slice and invalidates on host.recordPty', async () => {
    const paneByPtyId = new Map<string, PtyPane>()
    let captureCalls = 0
    let directPaneOfCalls = 0
    let paneReadCalls = 0
    let fakeNow = 0
    let projectedSnapshots = 0

    class CountingSliceRuntime extends OrcaRuntimeService {
      protected override toMobileSessionTabsResult(
        snapshot: RuntimeMobileSessionTabsSnapshot,
        projectionHost?: ReturnType<OrcaRuntimeService['getMobileSessionProjectionHost']>
      ) {
        projectedSnapshots += 1
        // Cross FRAME_SLICE_BUDGET_MS (8 ms) once at snapshot 60 to force exactly 2 slices deterministically.
        if (projectedSnapshots === 60) {
          fakeNow += 10
        }
        return super.toMobileSessionTabsResult(snapshot, projectionHost)
      }
      protected override paneOfPty(pty: PtyPaneSource | null | undefined): PtyPane {
        directPaneOfCalls += 1
        paneReadCalls += 1
        if (!pty) {
          return { tabId: null, paneKey: null, recordedAtGraphSequence: 0 }
        }
        return (
          paneByPtyId.get(pty.ptyId) ?? {
            tabId: pty.tabId ?? null,
            paneKey: pty.paneKey ?? null,
            recordedAtGraphSequence: 0
          }
        )
      }

      protected override captureTerminalPaneReader(): PtyPaneOf {
        captureCalls += 1
        return (pty) => {
          paneReadCalls += 1
          return (
            paneByPtyId.get(pty.ptyId) ?? {
              tabId: pty.tabId ?? null,
              paneKey: pty.paneKey ?? null,
              recordedAtGraphSequence: 0
            }
          )
        }
      }

      seedForSliceTest(): void {
        for (let i = 0; i < 15; i += 1) {
          const worktreeId = `repo::/fleet/wt-${i * 8}`
          const tabId = `tab-${i * 8}-0`
          const leafId = `${i.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
          const paneKey = makePaneKey(tabId, leafId)
          const pty = this.recordPtyWorktree(`pty-${i}`, worktreeId, {
            tabId,
            paneKey,
            connected: i < 3
          })
          paneByPtyId.set(`pty-${i}`, { tabId, paneKey, recordedAtGraphSequence: 1 })
          if (i < 3) {
            this.issuePtyHandle(pty)
          }
        }
        for (let w = 0; w < 120; w += 1) {
          const worktreeId = `repo::/fleet/wt-${w}`
          const matched = w % 8 === 0 && w / 8 < 15
          const leafId0 = matched
            ? `${(w / 8).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
            : `${(w + 1000).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
          const snapshot: RuntimeMobileSessionTabsSnapshot = {
            worktree: worktreeId,
            publicationEpoch: 'pub:1',
            snapshotVersion: 1,
            activeGroupId: null,
            activeTabId: `tab-${w}-0:${leafId0}`,
            activeTabType: 'terminal',
            tabs: [
              makeTerminalTab(`tab-${w}-0`, leafId0, null),
              makeTerminalTab(`tab-${w}-1`, 'pane:2', null)
            ]
          }
          this.storeMobileSessionSnapshot(worktreeId, snapshot)
        }
      }

      async runCollectAll() {
        return await this.collectMobileSessionTabsFrames(
          () => this.mobileSessionTabsByWorktree.values(),
          false
        )
      }

      readProjectionHost() {
        return this.getMobileSessionProjectionHost()
      }
    }

    const runtime = new CountingSliceRuntime()
    runtime.seedForSliceTest()
    captureCalls = 0
    directPaneOfCalls = 0
    paneReadCalls = 0
    projectedSnapshots = 0
    fakeNow = 0
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNow)
    let snapshots: Awaited<ReturnType<typeof runtime.runCollectAll>>['snapshots']
    try {
      ;({ snapshots } = await runtime.runCollectAll())
    } finally {
      nowSpy.mockRestore()
    }

    expect(snapshots).toHaveLength(120)
    // Deterministic 2-slice run: reverting beginSlice / sliceHost wiring causes 120 captureCalls
    // (or 3,600+ paneOfPty calls); removing post-yield beginSlice leaves only 1 captureCall.
    expect(directPaneOfCalls).toBeLessThanOrEqual(120)
    expect(captureCalls).toBe(2)
    expect(paneReadCalls - directPaneOfCalls).toBeLessThanOrEqual(15 * 2)

    // Verify host.recordPty invalidates the host's cached lookup mid-slice (switch-off and switch-on).
    const host = runtime.readProjectionHost()
    const oldTab = makeTerminalTab('tab-0-0', '00000000-0000-4000-8000-000000000000', null)
    const newTab = makeTerminalTab('tab-50-1', 'pane:2', null)
    expect(host.findPty('repo::/fleet/wt-0', oldTab, {})?.ptyId).toBe('pty-0')
    paneByPtyId.set('pty-0', {
      tabId: 'tab-50-1',
      paneKey: 'tab-50-1:pane:2',
      recordedAtGraphSequence: 2
    })
    host.recordPty('pty-0', 'repo::/fleet/wt-50', {
      tabId: 'tab-50-1',
      paneKey: 'tab-50-1:pane:2',
      connected: true
    })
    expect(host.findPty('repo::/fleet/wt-0', oldTab, {})).toBeNull()
    expect(host.findPty('repo::/fleet/wt-50', newTab, {})?.ptyId).toBe('pty-0')

    // Newly recorded mid-slice PTY must also appear immediately after host.recordPty invalidation.
    const createdTab = makeTerminalTab('tab-60-1', 'pane:2', null)
    expect(host.findPty('repo::/fleet/wt-60', createdTab, {})).toBeNull()
    paneByPtyId.set('pty-new', {
      tabId: 'tab-60-1',
      paneKey: 'tab-60-1:pane:2',
      recordedAtGraphSequence: 3
    })
    host.recordPty('pty-new', 'repo::/fleet/wt-60', {
      tabId: 'tab-60-1',
      paneKey: 'tab-60-1:pane:2',
      connected: true
    })
    expect(host.findPty('repo::/fleet/wt-60', createdTab, {})?.ptyId).toBe('pty-new')
  })
})
