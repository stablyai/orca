// Indexed O(1) PTY lookup for mobile/paired session-tab projection passes.
// Avoids O(tabs * ptys * partitions) paneOfPty -> surfaces() -> cachedPartition() scans during
// session.tabs.listAll and session.tabs.subscribeAll at multi-thousand-worktree scale.

import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { FIRST_PANE_ID } from '../../../../shared/workspace-layout/pane-key'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { PtyPaneOf } from '../../terminal/surface/pty-pane-query'

export type MobileTerminalPtyLookup = {
  findPty: (
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab,
    options?: { allowWorktreeOnlyMatch?: boolean }
  ) => RuntimePtyWorktreeRecord | null
}

type IndexedPtyEntry = {
  readonly order: number
  readonly pty: RuntimePtyWorktreeRecord
}

function tabPaneIndexKey(tabId: string, paneKey: string): string {
  return `${tabId}\0${paneKey}`
}

/** Captures a single main-surfaces pane reader and builds a lazy paneKey -> PTY index per slice. */
export function createMobileTerminalPtyLookup(
  ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>,
  capturePaneOf: () => PtyPaneOf,
  getPaneKey: (tab: RuntimeMobileSessionTerminalTab) => string
): MobileTerminalPtyLookup {
  let paneOf: PtyPaneOf | null = null
  let byTabAndPaneKey: Map<string, IndexedPtyEntry> | null = null

  const readPaneOf = (): PtyPaneOf => {
    paneOf ??= capturePaneOf()
    return paneOf
  }

  const ensureIndex = (): ReadonlyMap<string, IndexedPtyEntry> => {
    if (byTabAndPaneKey) {
      return byTabAndPaneKey
    }
    const index = new Map<string, IndexedPtyEntry>()
    const reader = readPaneOf()
    let order = 0
    for (const pty of ptysById.values()) {
      const recorded = reader(pty)
      if (recorded.tabId !== null && recorded.paneKey) {
        const key = tabPaneIndexKey(recorded.tabId, recorded.paneKey)
        if (!index.has(key)) {
          index.set(key, { order, pty })
        }
      }
      order += 1
    }
    byTabAndPaneKey = index
    return index
  }

  return {
    findPty(worktreeId, tab, options = {}) {
      if (ptysById.size === 0) {
        return null
      }
      const snapshotPtyId = tab.ptyId ?? tab.parentLayout?.ptyIdsByLeafId?.[tab.leafId] ?? null
      if (snapshotPtyId) {
        const pty = ptysById.get(snapshotPtyId)
        if (!pty) {
          return null
        }
        const paneKey = getPaneKey(tab)
        const recorded = readPaneOf()(pty)
        // Persisted PTY ids can collide after restart; require matching spawn-time pane identity before exposing them.
        if (
          pty.worktreeId === worktreeId &&
          recorded.tabId === tab.parentTabId &&
          recorded.paneKey === paneKey
        ) {
          return pty
        }
        if (
          options.allowWorktreeOnlyMatch === true &&
          pty.worktreeId === worktreeId &&
          recorded.tabId === null &&
          recorded.paneKey === null
        ) {
          return pty
        }
        return null
      }
      const index = ensureIndex()
      const primary = index.get(
        tabPaneIndexKey(tab.parentTabId, `${tab.parentTabId}:${tab.leafId}`)
      )
      if (tab.leafId !== `pane:${FIRST_PANE_ID}`) {
        return primary?.pty ?? null
      }
      const legacy = index.get(
        tabPaneIndexKey(tab.parentTabId, `${tab.parentTabId}:${FIRST_PANE_ID}`)
      )
      if (!primary) {
        return legacy?.pty ?? null
      }
      if (!legacy) {
        return primary.pty
      }
      return primary.order <= legacy.order ? primary.pty : legacy.pty
    }
  }
}
