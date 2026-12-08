// Perf contract (scale-audit Flow 5 — paired-client-snapshot): session.tabs.listAll and
// session.tabs.subscribeAll project ~3,925 worktrees (~7,850 terminal tabs). Previously
// findPtyForMobileTerminalTab scanned ptysById.values() per tab and called this.paneOfPty(pty) ->
// mainSurfaces().findPaneForPty() -> index.surfaces() -> cachedPartition() on every check
// (~927 ms of main CPU and 334 ms stalls).
// createMobileTerminalPtyLookup must capture the pane reader once per slice, resolve paneOf in
// O(|ptysById|) instead of O(|tabs| * |ptysById|), and match a full-scan oracle on every tab.

import { describe, expect, it } from 'vitest'
import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { FIRST_PANE_ID } from '../../../../shared/workspace-layout/pane-key'
import { isTerminalLeafId, makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { PtyPane, PtyPaneOf } from '../../terminal/surface/pty-pane-query'
import { createMobileTerminalPtyLookup } from './mobile-terminal-pty-lookup'

function paneKeyOf(tab: RuntimeMobileSessionTerminalTab): string {
  return isTerminalLeafId(tab.leafId)
    ? makePaneKey(tab.parentTabId, tab.leafId)
    : `${tab.parentTabId}:${/^pane:(\d+)$/.exec(tab.leafId)?.[1] ?? tab.leafId}`
}

function makeTerminalTab(
  worktreeId: string,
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
    ptyId,
    worktreeId
  } as RuntimeMobileSessionTerminalTab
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
      ptysById,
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
        wt,
        `tab-${w}-0`,
        w % 200 === 0 && w / 200 < 18
          ? `${(w / 200).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
          : leafId0,
        w === 9 ? 'pty-unrecorded' : w === 0 ? 'pty-0' : null
      )
      const tab1 = makeTerminalTab(wt, `tab-${w}-1`, w === 5 ? `pane:${FIRST_PANE_ID}` : 'pane:2')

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
  })
})
